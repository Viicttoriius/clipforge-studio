import type { HealthCheckResult, HealthReport, HealthStatus } from "@clipforge/shared";
import type { AppConfig } from "../config.js";
import type { Repositories } from "../db/repositories/index.js";
import type { EventBus } from "../lib/events.js";
import { resolveBinary, runProcess } from "../lib/proc.js";
import type { AIProviderRouter } from "../providers/ai/router.js";

export class SystemHealthService {
  constructor(
    private readonly config: AppConfig,
    private readonly repos: Repositories,
    private readonly aiRouter: AIProviderRouter,
    private readonly events?: EventBus,
  ) {}

  async runAll(): Promise<HealthReport> {
    const tools = this.repos.settings.get("tools");

    const ffmpegCheck = await this.checkFfmpeg(tools.ffmpeg);
    const [ffprobeCheck, nvencCheck, ytDlpCheck, twitchDlCheck, copilotCheck, agyCheck, ollamaCheck, workerCheck] =
      await Promise.all([
        this.checkSimpleBinary({
          id: "ffprobe",
          label: "FFprobe (metadatos de vídeo)",
          configured: tools.ffprobe,
          names: ["ffprobe"],
          args: ["-version"],
          required: true,
          fix: "Se instala junto a FFmpeg (`winget install Gyan.FFmpeg` en Windows o `brew install ffmpeg` en macOS).",
        }),
        this.checkNvenc(ffmpegCheck.meta.bin as string | null),
        this.checkSimpleBinary({
          id: "yt_dlp",
          label: "yt-dlp (ingesta selectiva en 2 fases)",
          configured: tools.ytDlp,
          names: ["yt-dlp"],
          args: ["--version"],
          required: true,
          fix: "Instala yt-dlp (`winget install yt-dlp.yt-dlp` o `pipx install yt-dlp`) o configura su ruta en Ajustes.",
        }),
        this.checkSimpleBinary({
          id: "twitch_downloader",
          label: "TwitchDownloaderCLI (chat JSON de VODs)",
          configured: tools.twitchDownloader,
          names: ["TwitchDownloaderCLI"],
          args: ["--version"],
          required: false,
          fix: "Opcional para chat histórico de Twitch: descarga TwitchDownloaderCLI desde GitHub Releases y añade su ruta en Ajustes.",
        }),
        this.aiRouter.getAdapter("copilot")!.checkHealth(),
        this.aiRouter.getAdapter("antigravity")!.checkHealth(),
        this.aiRouter.getAdapter("ollama")!.checkHealth(),
        this.checkMediaWorker(),
      ]);

    // Si yt-dlp no está como .exe global en PATH pero el Media Worker tiene el módulo Python `yt_dlp` activo, está operativo
    const resolvedYtDlpCheck: HealthCheckResult =
      ytDlpCheck.status !== "ok" && workerCheck.status === "ok" && workerCheck.meta.ytDlpModule === true
        ? {
            ...ytDlpCheck,
            status: "ok",
            version: "python -m yt_dlp (Media Worker)",
            detail: "Integrado directamente en el entorno Python firmado de services/media-worker.",
            fix: null,
          }
        : ytDlpCheck;

    const checks: HealthCheckResult[] = [
      ffmpegCheck,
      ffprobeCheck,
      nvencCheck,
      resolvedYtDlpCheck,
      twitchDlCheck,
      copilotCheck,
      agyCheck,
      ollamaCheck,
      workerCheck,
    ];

    const anyAiReady = [copilotCheck, agyCheck, ollamaCheck].some((c) => c.status === "ok");
    const requiredBroken = checks.some((c) => c.required && (c.status === "missing" || c.status === "error"));

    let overall: HealthStatus;
    if (requiredBroken || !anyAiReady) {
      overall = requiredBroken ? "error" : "degraded";
    } else if (checks.some((c) => c.status !== "ok")) {
      overall = "degraded";
    } else {
      overall = "ok";
    }

    const report: HealthReport = {
      overall,
      checkedAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      dataDir: this.config.dataDir,
      checks,
    };

    this.repos.healthSnapshots.save(report);
    this.events?.broadcast({ type: "health.updated", report });
    return report;
  }

  private async checkFfmpeg(configured: string | null): Promise<HealthCheckResult> {
    return this.checkSimpleBinary({
      id: "ffmpeg",
      label: "FFmpeg (recorte, subtítulos ASS y render)",
      configured,
      names: ["ffmpeg"],
      args: ["-version"],
      required: true,
      fix: "Instala FFmpeg con soporte NVENC (`winget install Gyan.FFmpeg`) o indica la ruta al ejecutable en Ajustes.",
    });
  }

  private async checkNvenc(ffmpegBin: string | null): Promise<HealthCheckResult> {
    const started = Date.now();
    const smi = resolveBinary(null, ["nvidia-smi"]);
    let gpuName: string | null = null;
    if (smi) {
      const gpuRes = await runProcess(smi, ["--query-gpu=name,driver_version", "--format=csv,noheader"], {
        timeoutMs: 5_000,
      });
      if (gpuRes.exitCode === 0 && gpuRes.stdout.trim()) {
        gpuName = gpuRes.stdout.trim().split(/\r?\n/)[0] ?? null;
      }
    }

    if (!ffmpegBin) {
      return {
        id: "nvenc",
        label: "Aceleración GPU NVIDIA (h264_nvenc)",
        status: gpuName ? "degraded" : "missing",
        required: false,
        version: gpuName,
        detail: gpuName
          ? `GPU detectada (${gpuName}), pendiente de instalar FFmpeg para verificar encoder h264_nvenc.`
          : "FFmpeg no instalado; se usará fallback automático libx264 (CPU) si no hay GPU NVIDIA.",
        fix: gpuName ? "Instala FFmpeg para activar renderizado por hardware NVENC." : null,
        latencyMs: Date.now() - started,
        meta: { gpuName },
      };
    }

    const enc = await runProcess(ffmpegBin, ["-hide_banner", "-encoders"], { timeoutMs: 6_000 });
    const hasH264Nvenc = /\bh264_nvenc\b/.test(enc.stdout);
    const hasHevcNvenc = /\bhevc_nvenc\b/.test(enc.stdout);

    if (hasH264Nvenc && gpuName) {
      return {
        id: "nvenc",
        label: "Aceleración GPU NVIDIA (h264_nvenc)",
        status: "ok",
        required: false,
        version: gpuName,
        detail: `h264_nvenc disponible${hasHevcNvenc ? " (+ hevc_nvenc)" : ""} sobre ${gpuName}.`,
        fix: null,
        latencyMs: Date.now() - started,
        meta: { gpuName, hasH264Nvenc, hasHevcNvenc },
      };
    }

    return {
      id: "nvenc",
      label: "Aceleración GPU NVIDIA (h264_nvenc)",
      status: "degraded",
      required: false,
      version: gpuName,
      detail: gpuName
        ? "GPU NVIDIA presente pero esta compilación de FFmpeg no incluye h264_nvenc. Fallback CPU (libx264) activo."
        : "Sin GPU NVIDIA detectada. Fallback automático a CPU (libx264) activo.",
      fix: gpuName ? "Instala una build completa de FFmpeg (gyan.dev full / BtbN) para habilitar h264_nvenc." : null,
      latencyMs: Date.now() - started,
      meta: { gpuName, hasH264Nvenc },
    };
  }

  private async checkMediaWorker(): Promise<HealthCheckResult> {
    const started = Date.now();
    const baseUrl = this.repos.settings.get("mediaWorker").baseUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(3_000) });
      if (!res.ok) {
        return {
          id: "media_worker",
          label: "Media Worker Python (FastAPI)",
          status: "error",
          required: false,
          version: null,
          detail: `HTTP ${res.status} en ${baseUrl}/health`,
          fix: "Revisa los logs del servicio `services/media-worker`.",
          latencyMs: Date.now() - started,
          meta: { baseUrl },
        };
      }
      const payload = (await res.json()) as {
        version?: string;
        python?: string;
        fasterWhisper?: boolean;
        cudaAvailable?: boolean;
        scipy?: boolean;
        pyav?: boolean;
      };
      return {
        id: "media_worker",
        label: "Media Worker Python (FastAPI)",
        status: "ok",
        required: false,
        version: payload.version ? `v${payload.version} (Py ${payload.python ?? "?"})` : "online",
        detail: `faster-whisper: ${payload.fasterWhisper ? (payload.cudaAvailable ? "CUDA GPU" : "CPU int8") : "no"} · scipy: ${payload.scipy ? "sí" : "no"} · PyAV: ${payload.pyav ? "sí" : "no"}`,
        fix: null,
        latencyMs: Date.now() - started,
        meta: { baseUrl, ...payload },
      };
    } catch {
      return {
        id: "media_worker",
        label: "Media Worker Python (FastAPI)",
        status: "degraded",
        required: false,
        version: null,
        detail: `No responde en ${baseUrl} (necesario a partir de Fase 2 para ASR y RMS).`,
        fix: "Ejecuta `pnpm dev` en la raíz o `pnpm --filter @clipforge/media-worker dev`.",
        latencyMs: Date.now() - started,
        meta: { baseUrl },
      };
    }
  }

  private async checkSimpleBinary(opts: {
    id: HealthCheckResult["id"];
    label: string;
    configured: string | null;
    names: readonly string[];
    args: readonly string[];
    required: boolean;
    fix: string;
  }): Promise<HealthCheckResult> {
    const started = Date.now();
    const bin = resolveBinary(opts.configured, opts.names);
    if (!bin) {
      return {
        id: opts.id,
        label: opts.label,
        status: "missing",
        required: opts.required,
        version: null,
        detail: opts.configured
          ? `La ruta configurada no existe: ${opts.configured}`
          : `No se encontró \`${opts.names[0]}\` en el PATH del sistema.`,
        fix: opts.fix,
        latencyMs: Date.now() - started,
        meta: { bin: null },
      };
    }

    const res = await runProcess(bin, opts.args, { timeoutMs: 6_000 });
    if (res.exitCode !== 0) {
      return {
        id: opts.id,
        label: opts.label,
        status: "error",
        required: opts.required,
        version: null,
        detail: (res.stderr || res.stdout || res.errorMessage || `Exit code ${res.exitCode}`).trim().slice(0, 240),
        fix: opts.fix,
        latencyMs: Date.now() - started,
        meta: { bin },
      };
    }

    const firstLine = (res.stdout || res.stderr).trim().split(/\r?\n/)[0] ?? "instalado";
    return {
      id: opts.id,
      label: opts.label,
      status: "ok",
      required: opts.required,
      version: firstLine.slice(0, 80),
      detail: bin,
      fix: null,
      latencyMs: Date.now() - started,
      meta: { bin },
    };
  }
}

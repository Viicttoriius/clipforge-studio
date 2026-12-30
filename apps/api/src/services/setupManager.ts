import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Job } from "@clipforge/shared";
import type { AppConfig } from "../config.js";
import type { Repositories } from "../db/repositories/index.js";
import type { EventBus } from "../lib/events.js";
import { resolveBinary, runProcess } from "../lib/proc.js";
import type { AntigravityCliAdapter, CopilotSdkAdapter } from "../providers/ai/index.js";
import type { AIProviderRouter } from "../providers/ai/router.js";
import type { SystemHealthService } from "./health.js";

export interface RecommendedOllamaModel {
  id: string;
  title: string;
  role: "text" | "vision";
  sizeLabel: string;
  badge: string;
  description: string;
}

export const RECOMMENDED_OLLAMA_MODELS: readonly RecommendedOllamaModel[] = [
  {
    id: "qwen3:4b",
    title: "Qwen 3 · 4B (Rápido)",
    role: "text",
    sizeLabel: "2.6 GB",
    badge: "LIGERO",
    description: "Ideal para limpiar subtítulos, corregir nombres de juegos y generar títulos al instante.",
  },
  {
    id: "qwen3:8b",
    title: "Qwen 3 · 8B (Estudio Pro)",
    role: "text",
    sizeLabel: "5.2 GB",
    badge: "RECOMENDADO GPU",
    description: "Excelente razonamiento en español e inglés para detectar momentos, estructurar capítulos y SEO.",
  },
  {
    id: "qwen2.5vl:7b",
    title: "Qwen 2.5 VL · 7B (Visión)",
    role: "vision",
    sizeLabel: "5.0 GB",
    badge: "VISIÓN 100% LOCAL",
    description: "Analiza fotogramas del directo, detecta pantallas BRB y elige la mejor miniatura sin coste.",
  },
  {
    id: "gemma3:4b",
    title: "Google Gemma 3 · 4B",
    role: "text",
    sizeLabel: "3.3 GB",
    badge: "MULTILINGÜE",
    description: "Modelo compacto y muy natural para descripciones, hashtags y resúmenes.",
  },
];

export type InstallableToolId = "ffmpeg" | "yt_dlp" | "twitch_downloader" | "ollama" | "copilot";

export class SetupAndAuthService {
  constructor(
    private readonly config: AppConfig,
    private readonly repos: Repositories,
    private readonly aiRouter: AIProviderRouter,
    private readonly healthService: SystemHealthService,
    private readonly events: EventBus,
  ) {}

  private copilotAdapter(): CopilotSdkAdapter {
    return this.aiRouter.getAdapter("copilot") as CopilotSdkAdapter;
  }

  private agyAdapter(): AntigravityCliAdapter {
    return this.aiRouter.getAdapter("antigravity") as AntigravityCliAdapter;
  }

  // ─────────────────────── 1) GitHub Copilot Login ───────────────────────

  async startCopilotLogin() {
    try {
      return await this.copilotAdapter().beginDeviceLogin(() => {
        void this.healthService.runAll();
        this.events.broadcast({
          type: "log",
          level: "info",
          message: "¡Sesión de GitHub Copilot autenticada correctamente!",
          at: new Date().toISOString(),
        });
      });
    } catch {
      // Fallback: abrir ventana de terminal interactiva con `copilot`
      this.openInteractiveTerminalForTool("copilot");
      return {
        mode: "open-url" as const,
        url: "https://github.com/login/device",
      };
    }
  }

  openInteractiveTerminalForTool(tool: "copilot" | "agy"): { launched: boolean; detail: string } {
    const toolsCfg = this.repos.settings.get("tools");
    const bin =
      tool === "copilot"
        ? resolveBinary(toolsCfg.copilot, ["copilot"])
        : resolveBinary(toolsCfg.agy, ["agy"]);

    if (!bin) {
      return {
        launched: false,
        detail:
          tool === "agy"
            ? "Antigravity CLI (`agy`) no está instalado todavía. Descárgalo desde antigravity.google."
            : "GitHub Copilot CLI no está instalado. Pulsa «Instalar Copilot CLI» primero.",
      };
    }

    if (process.platform === "win32") {
      const title = tool === "agy" ? "Google Antigravity Login" : "GitHub Copilot Login";
      const child = spawn("cmd.exe", ["/c", "start", title, "pwsh", "-NoExit", "-Command", `& "${bin}"`], {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      child.unref();
    } else if (process.platform === "darwin") {
      const child = spawn("open", ["-a", "Terminal", bin], { detached: true, stdio: "ignore" });
      child.unref();
    } else {
      const child = spawn("x-terminal-emulator", ["-e", bin], { detached: true, stdio: "ignore" });
      child.unref();
    }

    return {
      launched: true,
      detail:
        tool === "agy"
          ? "Se abrió una ventana de Antigravity para completar el inicio de sesión con Google. Al terminar pulsa «Verificar estado»."
          : "Se abrió una ventana de GitHub Copilot para completar el inicio de sesión. Al terminar pulsa «Verificar estado».",
    };
  }

  async logoutCopilot(): Promise<void> {
    await this.copilotAdapter().logout();
    await this.healthService.runAll();
  }

  async getCopilotCatalog() {
    const cfg = this.repos.settings.get("ai").copilot;
    const cat = await this.copilotAdapter().listAvailableModels();
    return {
      enabled: cfg.enabled,
      authenticated: cat.authenticated,
      login: cat.login,
      live: cat.live,
      activeTextModel: cfg.model,
      activeVisionModel: cfg.visionModel,
      models: cat.models,
    };
  }

  // ─────────────────────── 2) Google Antigravity Status & Quota ───────────────────────

  async getAntigravityStatus() {
    const cfg = this.repos.settings.get("ai").antigravity;
    const bin = resolveBinary(this.repos.settings.get("tools").agy, ["agy"]);
    if (!bin) {
      const fallback = await this.agyAdapter().listAvailableModels();
      return {
        installed: false,
        bin: null,
        authenticated: false,
        enabled: cfg.enabled,
        activeModel: cfg.model,
        activeEffort: cfg.effort,
        minQuotaPercent: cfg.minQuotaPercent,
        liveModels: false,
        models: fallback.models,
        groups: [],
        downloadUrl: "https://antigravity.google",
      };
    }
    const [check, quota, modelCat] = await Promise.all([
      this.agyAdapter().checkHealth(),
      this.agyAdapter().inspectQuota(bin, true),
      this.agyAdapter().listAvailableModels(),
    ]);
    return {
      installed: true,
      bin,
      authenticated: check.status === "ok" || check.status === "degraded",
      version: check.version,
      enabled: cfg.enabled,
      activeModel: cfg.model,
      activeEffort: cfg.effort,
      minQuotaPercent: cfg.minQuotaPercent,
      liveModels: modelCat.live,
      models: modelCat.models,
      groups: quota.groups,
      downloadUrl: "https://antigravity.google",
    };
  }

  // ─────────────────────── 3) Ollama Daemon & Model Store ───────────────────────

  async getOllamaCatalog() {
    const cfg = this.repos.settings.get("ai").ollama;
    const baseUrl = cfg.baseUrl.replace(/\/+$/, "");
    const bin = resolveBinary(null, ["ollama"]);

    let daemonRunning = false;
    let installedModels: { name: string; sizeBytes: number; modifiedAt: string | null }[] = [];

    try {
      const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(2_500) });
      if (res.ok) {
        daemonRunning = true;
        const data = (await res.json()) as {
          models?: { name: string; size?: number; modified_at?: string }[];
        };
        installedModels = (data.models ?? []).map((m) => ({
          name: m.name,
          sizeBytes: m.size ?? 0,
          modifiedAt: m.modified_at ?? null,
        }));
      }
    } catch {
      daemonRunning = false;
    }

    return {
      binaryInstalled: Boolean(bin),
      binaryPath: bin,
      daemonRunning,
      baseUrl,
      activeTextModel: cfg.model,
      activeVisionModel: cfg.visionModel,
      installedModels,
      recommended: RECOMMENDED_OLLAMA_MODELS,
    };
  }

  async startOllamaDaemon(): Promise<{ running: boolean; detail: string }> {
    const cfg = this.repos.settings.get("ai").ollama;
    const baseUrl = cfg.baseUrl.replace(/\/+$/, "");

    const probe = async () => {
      try {
        const r = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(2_000) });
        return r.ok;
      } catch {
        return false;
      }
    };

    if (await probe()) {
      await this.healthService.runAll();
      return { running: true, detail: "Ollama ya está encendido y listo." };
    }

    const bin = resolveBinary(null, ["ollama"]);
    if (!bin) {
      return {
        running: false,
        detail: "Ollama no está instalado todavía. Pulsa «Instalar Ollama en 1 clic» primero.",
      };
    }

    const child = spawn(bin, ["serve"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();

    for (let i = 0; i < 14; i++) {
      await new Promise((r) => setTimeout(r, 600));
      if (await probe()) {
        await this.healthService.runAll();
        return { running: true, detail: "Motor local Ollama iniciado correctamente." };
      }
    }

    return { running: false, detail: "Se lanzó `ollama serve`, pero aún no responde en el puerto 11434." };
  }

  async pullOllamaModel(modelName: string, setAsDefaultFor?: "text" | "vision"): Promise<Job> {
    const cleanModel = modelName.trim();
    if (!cleanModel) throw new Error("Indica el nombre del modelo a descargar.");

    // Encender Ollama automáticamente si estaba apagado
    const started = await this.startOllamaDaemon();
    if (!started.running) {
      throw new Error(started.detail);
    }

    const job = this.repos.jobs.enqueue(
      "ollama_pull",
      { model: cleanModel, role: setAsDefaultFor ?? null },
      null,
      `Iniciando descarga del modelo ${cleanModel} desde Ollama...`,
    );
    this.events.broadcast({
      type: "job.updated",
      job: this.repos.jobs.updateProgress(job.id, { status: "running", progress: 0.02 })!,
    });

    const baseUrl = this.repos.settings.get("ai").ollama.baseUrl.replace(/\/+$/, "");

    void (async () => {
      try {
        const res = await fetch(`${baseUrl}/api/pull`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: cleanModel, stream: true }),
        });
        if (!res.ok || !res.body) {
          throw new Error(`Ollama /api/pull respondió HTTP ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let lastBroadcast = 0;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const evt = JSON.parse(line) as {
                status?: string;
                completed?: number;
                total?: number;
                error?: string;
              };
              if (evt.error) throw new Error(evt.error);

              const now = Date.now();
              if (now - lastBroadcast > 350) {
                lastBroadcast = now;
                const pct =
                  evt.total && evt.total > 0 && evt.completed !== undefined
                    ? Math.min(0.98, Math.max(0.03, evt.completed / evt.total))
                    : 0.1;
                const mbText =
                  evt.total && evt.completed !== undefined
                    ? ` (${(evt.completed / 1e6).toFixed(0)} / ${(evt.total / 1e6).toFixed(0)} MB)`
                    : "";
                const upd = this.repos.jobs.updateProgress(job.id, {
                  progress: pct,
                  message: `Descargando ${cleanModel}: ${evt.status ?? "procesando"}${mbText}`,
                });
                if (upd) this.events.broadcast({ type: "job.updated", job: upd });
              }
            } catch (parseErr) {
              if (parseErr instanceof Error && parseErr.message !== "Unexpected end of JSON input") {
                throw parseErr;
              }
            }
          }
        }

        if (setAsDefaultFor === "vision") {
          this.repos.settings.patch({ ai: { ollama: { visionModel: cleanModel } } });
        } else if (setAsDefaultFor === "text") {
          this.repos.settings.patch({ ai: { ollama: { model: cleanModel } } });
        }

        await this.healthService.runAll();
        const doneJob = this.repos.jobs.updateProgress(job.id, {
          status: "succeeded",
          progress: 1,
          message: `Modelo ${cleanModel} instalado y listo para usar.`,
          result: { model: cleanModel },
        })!;
        this.events.broadcast({ type: "job.updated", job: doneJob });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const failJob = this.repos.jobs.updateProgress(job.id, {
          status: "failed",
          message: `Fallo descargando ${cleanModel}: ${msg}`,
          error: msg,
        })!;
        this.events.broadcast({ type: "job.updated", job: failJob });
      }
    })();

    return job;
  }

  async deleteOllamaModel(modelName: string): Promise<void> {
    const baseUrl = this.repos.settings.get("ai").ollama.baseUrl.replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/api/delete`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: modelName }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`No se pudo eliminar el modelo ${modelName} (HTTP ${res.status})`);
    }
    await this.healthService.runAll();
  }

  // ─────────────────────── 4) Auto-Instalador en 1 Clic de Herramientas ───────────────────────

  startToolInstall(toolId: InstallableToolId): Job {
    const job = this.repos.jobs.enqueue(
      "install_tool",
      { toolId },
      null,
      `Instalando dependencia ${toolId}...`,
    );
    this.events.broadcast({
      type: "job.updated",
      job: this.repos.jobs.updateProgress(job.id, { status: "running", progress: 0.1 })!,
    });

    void (async () => {
      try {
        if (toolId === "twitch_downloader") {
          await this.installTwitchDownloaderCli(job.id);
        } else if (toolId === "copilot") {
          const npmBin = resolveBinary(null, ["npm"]) ?? "npm";
          const r = await runProcess(npmBin, ["install", "-g", "@github/copilot"], { timeoutMs: 5 * 60_000 });
          if (r.exitCode !== 0) {
            throw new Error((r.stderr || r.stdout || "npm install falló").slice(0, 300));
          }
        } else {
          const wingetIds: Record<"ffmpeg" | "yt_dlp" | "ollama", string> = {
            ffmpeg: "Gyan.FFmpeg",
            yt_dlp: "yt-dlp.yt-dlp",
            ollama: "Ollama.Ollama",
          };
          const winget = resolveBinary(null, ["winget"]);
          if (!winget) {
            throw new Error("winget no está disponible en este sistema para la instalación silenciosa.");
          }
          const pkgId = wingetIds[toolId];
          const r = await runProcess(
            winget,
            [
              "install",
              "--id",
              pkgId,
              "-e",
              "--silent",
              "--accept-package-agreements",
              "--accept-source-agreements",
            ],
            { timeoutMs: 10 * 60_000 },
          );
          if (r.exitCode !== 0 && !/already installed|ya est[aá] instalado/i.test(r.stdout + r.stderr)) {
            throw new Error((r.stderr || r.stdout || `winget exit ${r.exitCode}`).slice(0, 350));
          }
        }

        await this.healthService.runAll();
        const doneJob = this.repos.jobs.updateProgress(job.id, {
          status: "succeeded",
          progress: 1,
          message: `${toolId} instalado y verificado correctamente.`,
        })!;
        this.events.broadcast({ type: "job.updated", job: doneJob });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const failJob = this.repos.jobs.updateProgress(job.id, {
          status: "failed",
          message: `No se pudo instalar ${toolId}: ${msg}`,
          error: msg,
        })!;
        this.events.broadcast({ type: "job.updated", job: failJob });
      }
    })();

    return job;
  }

  private async installTwitchDownloaderCli(jobId: string): Promise<void> {
    const binDir = join(this.config.dataDir, "bin");
    mkdirSync(binDir, { recursive: true });

    const relRes = await fetch("https://api.github.com/repos/lay295/TwitchDownloader/releases/latest", {
      headers: { "User-Agent": "ClipForgeStudio/0.5", Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!relRes.ok) {
      throw new Error(`GitHub Releases respondió HTTP ${relRes.status}`);
    }
    const release = (await relRes.json()) as {
      assets?: { name: string; browser_download_url: string }[];
    };

    const platformToken =
      process.platform === "win32"
        ? "Windows-x64"
        : process.platform === "darwin"
          ? "MacOS"
          : "Linux-x64";

    const asset = (release.assets ?? []).find(
      (a) => a.name.includes("TwitchDownloaderCLI") && a.name.includes(platformToken) && a.name.endsWith(".zip"),
    );
    if (!asset) {
      throw new Error(`No se encontró paquete CLI para ${platformToken} en la última release.`);
    }

    this.events.broadcast({
      type: "job.updated",
      job: this.repos.jobs.updateProgress(jobId, {
        progress: 0.4,
        message: `Descargando ${asset.name}...`,
      })!,
    });

    const zipRes = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(3 * 60_000) });
    if (!zipRes.ok) throw new Error(`Descarga falló (HTTP ${zipRes.status})`);
    const zipBytes = Buffer.from(await zipRes.arrayBuffer());
    const zipPath = join(this.config.tmpDir, asset.name);
    writeFileSync(zipPath, zipBytes);

    const tarBin = resolveBinary(null, ["tar"]) ?? "tar";
    const extract = await runProcess(tarBin, ["-xf", zipPath, "-C", binDir], { timeoutMs: 60_000 });
    if (extract.exitCode !== 0) {
      throw new Error(`Error extrayendo ZIP: ${extract.stderr || extract.stdout}`);
    }

    const exeName = process.platform === "win32" ? "TwitchDownloaderCLI.exe" : "TwitchDownloaderCLI";
    const exePath = join(binDir, exeName);
    if (!existsSync(exePath)) {
      throw new Error("El archivo extraído no contiene el ejecutable TwitchDownloaderCLI.");
    }

    this.repos.settings.patch({ tools: { twitchDownloader: exePath } });
  }
}

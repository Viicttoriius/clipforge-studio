import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ChatMessageSchema,
  type ChatMessage,
  type ClipCandidate,
  type HypeWindow,
  type Job,
  type Vod,
  type VodPipelineStatus,
} from "@clipforge/shared";
import type { AppConfig } from "../config.js";
import type { Repositories } from "../db/repositories/index.js";
import type { EventBus } from "../lib/events.js";
import { AllAIProvidersFailedError, type AIProviderRouter } from "../providers/ai/index.js";
import { computeHypeScore } from "./hypeScorer.js";
import type { MediaWorkerClient } from "./mediaWorkerClient.js";

function loadChatJsonl(filePath: string | null): ChatMessage[] {
  if (!filePath || !existsSync(filePath)) return [];
  const raw = readFileSync(filePath, "utf8");
  const out: ChatMessage[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = ChatMessageSchema.safeParse(JSON.parse(trimmed));
      if (parsed.success) out.push(parsed.data);
    } catch {
      // ignorar línea corrupta aislada
    }
  }
  return out;
}

export class PipelineRunner {
  private readonly activeByVod = new Map<string, Job>();
  private readonly queue: { vodId: string; jobId: string }[] = [];
  private processing = false;

  constructor(
    private readonly config: AppConfig,
    private readonly repos: Repositories,
    private readonly worker: MediaWorkerClient,
    private readonly aiRouter: AIProviderRouter,
    private readonly events: EventBus,
  ) {}

  private vodWorkspaceDir(vodId: string): string {
    const customWs = this.repos.settings.get("storage").workspaceDir;
    const base = customWs?.trim() ? resolve(customWs.trim()) : join(this.config.dataDir, "workspace");
    const dir = join(base, "vods", vodId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  enqueuePhase1(vodId: string): { vod: Vod; job: Job } {
    const vod = this.repos.vods.getById(vodId);
    if (!vod) throw new Error("VOD no encontrado");

    const existing = this.activeByVod.get(vodId);
    if (existing) {
      return { vod, job: existing };
    }

    const updatedVod = this.setVodStatus(vodId, "queued", null);
    const job = this.repos.jobs.enqueue(
      "ingest_audio",
      { vodId, phase: 1 },
      vodId,
      "En cola para análisis Fase 1 (Audio + Chat + Whisper + Hype + IA)",
    );
    this.activeByVod.set(vodId, job);
    this.events.broadcast({ type: "job.updated", job });

    this.queue.push({ vodId, jobId: job.id });
    void this.drainQueue();
    return { vod: updatedVod, job };
  }

  /**
   * Re-ejecuta únicamente la preselección editorial de IA sobre las ventanas Hype (±45s) ya calculadas.
   */
  async rerunAiSelection(vodId: string): Promise<{ clips: ClipCandidate[]; usedAi: boolean; warning: string | null }> {
    const vod = this.repos.vods.getById(vodId);
    if (!vod) throw new Error("VOD no encontrado");
    const windows = this.repos.hype.listByVod(vodId);
    if (windows.length === 0) {
      throw new Error("Este VOD aún no tiene ventanas de Hype Score. Ejecuta primero el análisis Fase 1.");
    }

    const chatAsset = this.repos.vods.listAssets(vodId).find((a) => a.kind === "chat_jsonl");
    const chatMessages = loadChatJsonl(chatAsset?.path ?? null);

    this.setVodStatus(vodId, "ai_review", null);
    const res = await this.evaluateWindowsWithAi(vod, windows, chatMessages, true);
    this.setVodStatus(vodId, "awaiting_review", null);
    return res;
  }

  private async drainQueue(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift()!;
        await this.runVodPhase1(next.vodId, next.jobId);
      }
    } finally {
      this.processing = false;
    }
  }

  private setVodStatus(vodId: string, status: VodPipelineStatus, error: string | null): Vod {
    const updated = this.repos.vods.setStatus(vodId, status, error)!;
    this.events.broadcast({ type: "vod.upserted", vod: updated });
    return updated;
  }

  private reportJob(
    vodId: string,
    jobId: string,
    patch: Parameters<Repositories["jobs"]["updateProgress"]>[1],
  ): Job {
    const updated = this.repos.jobs.updateProgress(jobId, patch)!;
    if (updated.status === "running" || updated.status === "queued") {
      this.activeByVod.set(vodId, updated);
    } else {
      this.activeByVod.delete(vodId);
    }
    this.events.broadcast({ type: "job.updated", job: updated });
    return updated;
  }

  private async runVodPhase1(vodId: string, jobId: string): Promise<void> {
    const vod = this.repos.vods.getById(vodId);
    if (!vod) {
      this.activeByVod.delete(vodId);
      return;
    }

    const workDir = this.vodWorkspaceDir(vodId);

    try {
      // ── 1) Ingesta ligera: solo pista de audio + chat JSONL ──
      this.setVodStatus(vodId, "ingesting_audio", null);
      this.reportJob(vodId, jobId, {
        status: "running",
        progress: 0.06,
        message: vod.localPath
          ? "Extrayendo pista de audio mono 16 kHz desde grabación local..."
          : "Descargando únicamente stream de audio comprimido (sin vídeo)...",
      });

      const existingAssets = this.repos.vods.listAssets(vodId);
      const existingChatAsset = existingAssets.find((a) => a.kind === "chat_jsonl");

      const [audioRes, chatRes] = await Promise.all([
        this.worker.ingestAudio({
          vodId,
          outputDir: workDir,
          localPath: vod.localPath,
          sourceUrl: vod.vodUrl,
        }),
        this.worker.ingestChat({
          vodId,
          platform: vod.platform,
          externalId: vod.externalId,
          outputDir: workDir,
          sourceUrl: vod.vodUrl,
          existingJsonlPath: existingChatAsset?.path ?? null,
        }),
      ]);

      this.repos.vods.replaceAsset(vodId, "audio", audioRes.wavPath, audioRes.wavSizeBytes, {
        mode: audioRes.mode,
        previewAudioPath: audioRes.previewAudioPath,
        sampleRate: 16000,
      });
      if (audioRes.durationSec > 0) {
        const withDur = this.repos.vods.setDuration(vodId, audioRes.durationSec);
        if (withDur) this.events.broadcast({ type: "vod.upserted", vod: withDur });
      }

      if (chatRes.available && chatRes.chatPath && existsSync(chatRes.chatPath)) {
        this.repos.vods.replaceAsset(vodId, "chat_jsonl", chatRes.chatPath, statSync(chatRes.chatPath).size, {
          source: chatRes.source,
          messageCount: chatRes.messageCount,
        });
      }

      // ── 2) Transcripción palabra por palabra (faster-whisper) ──
      this.setVodStatus(vodId, "transcribing", null);
      this.reportJob(vodId, jobId, {
        progress: 0.3,
        message: `Transcribiendo voz palabra por palabra con faster-whisper (${this.repos.settings.get("mediaWorker").whisperModel})...`,
      });

      const asrRes = await this.worker.transcribe(audioRes.wavPath);
      this.repos.transcripts.replaceForVod(vodId, asrRes.segments);

      // ── 3) Análisis de energía RMS/silencios (SciPy) + Motor Multiseñal Hype Score ──
      this.setVodStatus(vodId, "analyzing", null);
      this.reportJob(vodId, jobId, {
        progress: 0.68,
        message: `Calculando picos RMS (${asrRes.device.toUpperCase()}) y mapa de calor Hype Score...`,
      });

      const signalRes = await this.worker.analyzeSignals(audioRes.wavPath);
      const chatMessages = loadChatJsonl(chatRes.chatPath);
      const mwCfg = this.repos.settings.get("mediaWorker");

      const hypeOut = computeHypeScore({
        vodId,
        durationSec: signalRes.durationSec || audioRes.durationSec,
        rmsNorm: signalRes.rmsNorm,
        bucketSec: signalRes.bucketSec,
        segments: asrRes.segments,
        chatMessages,
        weights: this.repos.settings.get("hype"),
        minScore: mwCfg.minHypeScore,
        maxWindows: mwCfg.maxCandidateWindows,
      });

      this.repos.timelines.upsert({
        vodId,
        durationSec: signalRes.durationSec || audioRes.durationSec,
        waveform: signalRes.waveform,
        heatmap: hypeOut.heatmap,
        silences: signalRes.silences,
        chatCount: chatMessages.length,
        segmentCount: asrRes.segmentCount,
      });

      const savedWindows = this.repos.hype.replaceForVod(vodId, hypeOut.windows);

      // ── 4) Preselección editorial con IA sobre bloques candidatos (±45s) ──
      this.setVodStatus(vodId, "ai_review", null);
      this.reportJob(vodId, jobId, {
        progress: 0.85,
        message: `Evaluando ${savedWindows.length} ventanas candidatas (±45s) con AIProviderRouter...`,
      });

      const freshVod = this.repos.vods.getById(vodId)!;
      const aiSummary = await this.evaluateWindowsWithAi(freshVod, savedWindows, chatMessages, false);

      this.setVodStatus(vodId, "awaiting_review", null);
      this.reportJob(vodId, jobId, {
        status: "succeeded",
        progress: 1,
        message: aiSummary.warning
          ? `Listo para Revisión (${aiSummary.clips.length} clips por Hype local · ${aiSummary.warning})`
          : `Listo para Revisión (${aiSummary.clips.length} clips seleccionados con IA)`,
        result: {
          durationSec: signalRes.durationSec,
          segments: asrRes.segmentCount,
          whisperDevice: asrRes.device,
          chatMessages: chatMessages.length,
          hypeWindows: savedWindows.length,
          clipsCreated: aiSummary.clips.length,
          usedAi: aiSummary.usedAi,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setVodStatus(vodId, "failed", msg);
      this.reportJob(vodId, jobId, {
        status: "failed",
        message: `Fallo en Fase 1: ${msg}`,
        error: msg,
      });
    }
  }

  private async evaluateWindowsWithAi(
    vod: Vod,
    windows: readonly HypeWindow[],
    chatMessages: readonly ChatMessage[],
    strictAi: boolean,
  ): Promise<{ clips: ClipCandidate[]; usedAi: boolean; warning: string | null }> {
    const defaultTpl = this.repos.templates.resolveForGame(vod.game);
    this.repos.clips.deleteUnapprovedForVod(vod.id);

    if (windows.length === 0) {
      return { clips: [], usedAi: false, warning: "No se detectaron ventanas con audio o actividad" };
    }

    const windowInputs = windows.slice(0, 25).map((w) => {
      const transcript =
        this.repos.transcripts.formatRangeAsText(vod.id, w.contextStartSec, w.contextEndSec).slice(0, 18_000) ||
        "(Segmento sin voz transcrita — posible reacción visual / gameplay puro)";
      const chatSample = chatMessages
        .filter((c) => c.t >= Math.max(0, w.startSec - 10) && c.t <= w.endSec + 10)
        .slice(0, 120);
      return {
        windowId: w.id,
        startSec: w.startSec,
        endSec: w.endSec,
        contextStartSec: w.contextStartSec,
        contextEndSec: w.contextEndSec,
        hypeScore: w.score,
        transcript,
        chatSample,
      };
    });

    try {
      const aiRes = await this.aiRouter.execute({
        task: "moment_detection",
        vodId: vod.id,
        language: this.repos.settings.get("mediaWorker").whisperLanguage === "en" ? "en" : "es",
        input: {
          vodTitle: vod.title,
          game: vod.game,
          windows: windowInputs,
        },
      });

      this.repos.hype.markSentToAi(windowInputs.map((w) => w.windowId), true);
      const winById = new Map(windows.map((w) => [w.id, w]));
      const created: ClipCandidate[] = [];

      for (const m of aiRes.data.moments) {
        if (!m.isClipWorthy) continue;
        const win = winById.get(m.windowId) ?? windows[0]!;
        const startSec = Math.max(win.contextStartSec, Math.min(m.startSec, win.contextEndSec - 2));
        const endSec = Math.min(win.contextEndSec, Math.max(startSec + 3, m.endSec));
        created.push(
          this.repos.clips.create({
            vodId: vod.id,
            hypeWindowId: win.id,
            templateId: defaultTpl?.id ?? null,
            kind: m.kind,
            startSec,
            endSec,
            title: m.title,
            description: m.rationale,
            hashtags: vod.game ? [vod.game.replace(/\s+/g, "")] : [],
            aiScore: m.score,
            aiProvider: aiRes.provider,
            aiRationale: m.rationale,
            status: "candidate",
          }),
        );
      }

      return { clips: created, usedAi: true, warning: null };
    } catch (err) {
      if (strictAi || !(err instanceof AllAIProvidersFailedError)) {
        throw err;
      }

      // Fallback determinista Local-First cuando el usuario aún no ha autenticado Copilot/Antigravity ni levantado Ollama
      const created: ClipCandidate[] = windows.map((w, idx) => {
        const snippet = this.repos.transcripts
          .listInRange(vod.id, w.startSec, w.endSec)
          .map((s) => s.text)
          .join(" ")
          .trim();
        const autoTitle = snippet
          ? `${snippet.slice(0, 68)}${snippet.length > 68 ? "…" : ""}`
          : `${vod.game ?? vod.channel} · Pico Hype #${idx + 1} (${Math.round(w.score)} pts)`;

        return this.repos.clips.create({
          vodId: vod.id,
          hypeWindowId: w.id,
          templateId: defaultTpl?.id ?? null,
          kind: idx === 0 ? "teaser" : "short",
          startSec: w.startSec,
          endSec: w.endSec,
          title: autoTitle,
          description: `Preselección multiseñal local (Hype ${w.score.toFixed(1)}/100).`,
          hashtags: vod.game ? [vod.game.replace(/\s+/g, "")] : [],
          aiScore: Math.round(w.score),
          aiProvider: null,
          aiRationale:
            "Generado por Hype Score local porque ningún proveedor de IA estaba activo/autenticado. Pulsa «Re-evaluar con IA» tras conectar Copilot, Antigravity u Ollama.",
          status: "candidate",
        });
      });

      return {
        clips: created,
        usedAi: false,
        warning: "IA sin proveedor autenticado; candidatos creados con Hype Score local",
      };
    }
  }
}

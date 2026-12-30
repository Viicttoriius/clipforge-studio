import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import type {
  ApproveAndSchedule,
  ApproveLongformPublish,
  PlatformConnectionPublic,
  PublishJob,
  PublishPlatformId,
  PublishTarget,
} from "@clipforge/shared";
import type { AppConfig } from "../config.js";
import type { PlatformConnectionRepository } from "../db/repositories/connections.js";
import type { Repositories } from "../db/repositories/index.js";
import type { EventBus } from "../lib/events.js";
import { InstagramPublishAdapter } from "../providers/publish/instagramAdapter.js";
import { TikTokPublishAdapter } from "../providers/publish/tiktokAdapter.js";
import { generatePkcePair, type PublishProviderAdapter } from "../providers/publish/types.js";
import { YouTubePublishAdapter } from "../providers/publish/youtubeAdapter.js";
import type { RenderAndLongformService } from "./renderService.js";

interface PendingOAuthSession {
  platform: PublishPlatformId;
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
}

const TARGET_TO_PLATFORM: Record<PublishTarget, PublishPlatformId> = {
  youtube: "youtube",
  youtube_shorts: "youtube",
  tiktok: "tiktok",
  instagram_reels: "instagram",
};

export class PublishSchedulerService {
  private readonly adapters: ReadonlyMap<PublishPlatformId, PublishProviderAdapter>;
  private readonly pendingOAuth = new Map<string, PendingOAuthSession>();
  private readonly inFlightJobs = new Set<string>();
  private ticker: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly repos: Repositories,
    private readonly connections: PlatformConnectionRepository,
    private readonly renderer: RenderAndLongformService,
    private readonly events: EventBus,
    customAdapters?: readonly PublishProviderAdapter[],
  ) {
    const list = customAdapters ?? [
      new YouTubePublishAdapter(),
      new TikTokPublishAdapter(),
      new InstagramPublishAdapter(),
    ];
    this.adapters = new Map(list.map((a) => [a.platform, a]));
  }

  private apiBaseUrl(): string {
    return `http://${this.config.host}:${this.config.port}`;
  }

  startBackgroundTicker(intervalMs = 30_000): void {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      void this.processDueJobs();
    }, intervalMs);
    this.ticker.unref();
  }

  stopBackgroundTicker(): void {
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  listConnections(): PlatformConnectionPublic[] {
    return this.connections.listPublic(this.apiBaseUrl());
  }

  saveOAuthClient(platform: PublishPlatformId, clientId: string, clientSecret?: string): PlatformConnectionPublic[] {
    const prev = this.connections.getClientCredentials(platform);
    this.connections.saveClientCredentials(platform, {
      clientId: clientId.trim(),
      clientSecret: clientSecret !== undefined ? clientSecret.trim() || null : (prev?.clientSecret ?? null),
    });
    return this.listConnections();
  }

  disconnectPlatform(platform: PublishPlatformId, removeClient = false): PlatformConnectionPublic[] {
    this.connections.disconnect(platform, removeClient);
    return this.listConnections();
  }

  beginOAuthFlow(platform: PublishPlatformId): { authorizeUrl: string; redirectUri: string } {
    const adapter = this.adapters.get(platform);
    if (!adapter) throw new Error(`Plataforma no soportada: ${platform}`);

    const client = this.connections.getClientCredentials(platform);
    if (!client) {
      throw new Error(`Guarda primero el Client ID de ${platform} en la bóveda cifrada.`);
    }

    const state = randomBytes(18).toString("base64url");
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const redirectUri = `${this.apiBaseUrl()}/api/oauth/${platform}/callback`;

    // Limpiar estados caducados (>10 min)
    const now = Date.now();
    for (const [k, v] of this.pendingOAuth) {
      if (now - v.createdAt > 10 * 60_000) this.pendingOAuth.delete(k);
    }
    this.pendingOAuth.set(state, { platform, codeVerifier, redirectUri, createdAt: now });

    const authorizeUrl = adapter.buildAuthorizeUrl({ client, redirectUri, state, codeChallenge });
    return { authorizeUrl, redirectUri };
  }

  async completeOAuthCallback(platform: PublishPlatformId, code: string, state: string): Promise<string> {
    const pending = this.pendingOAuth.get(state);
    if (!pending || pending.platform !== platform) {
      throw new Error("Estado OAuth inválido o expirado. Vuelve a iniciar la conexión desde ClipForge Studio.");
    }
    this.pendingOAuth.delete(state);

    const adapter = this.adapters.get(platform)!;
    const client = this.connections.getClientCredentials(platform);
    if (!client) throw new Error("Credenciales OAuth eliminadas durante el flujo.");

    const exchanged = await adapter.exchangeCode({
      client,
      code,
      redirectUri: pending.redirectUri,
      codeVerifier: pending.codeVerifier,
    });

    this.connections.saveTokens(platform, exchanged.tokens, exchanged.accountName, exchanged.scopes);
    this.events.broadcast({
      type: "log",
      level: "info",
      message: `Cuenta OAuth conectada en ${platform.toUpperCase()}: ${exchanged.accountName}`,
      at: new Date().toISOString(),
    });
    return exchanged.accountName;
  }

  async approveClipPublish(input: ApproveAndSchedule): Promise<PublishJob> {
    const clip = this.repos.clips.getById(input.clipId);
    if (!clip) throw new Error("Clip no encontrado");

    this.repos.clips.update(clip.id, {
      status: input.privacy === "scheduled" ? "scheduled" : "approved",
    });
    const job = this.repos.publish.approveAndSchedule(input);

    if (input.dispatchNow) {
      return this.dispatchJob(job.id, { dryRun: false });
    }
    return job;
  }

  async approveLongformPublish(input: ApproveLongformPublish): Promise<PublishJob> {
    const vod = this.repos.vods.getById(input.vodId);
    if (!vod) throw new Error("VOD no encontrado");
    let project = this.repos.longform.getByVodId(input.vodId);
    if (!project) {
      project = await this.renderer.planLongform(input.vodId);
    }

    const winningThumb = project.thumbnails[project.selectedThumbnailIdx]?.path ?? null;

    // Creamos un ClipCandidate de tipo `chapter` que representa al máster 16:9 en la cola de publicación
    const longClip = this.repos.clips.create({
      vodId: vod.id,
      kind: "chapter",
      startSec: 0,
      endSec: Math.max(1, project.finalDurationSec),
      title: input.title,
      description: input.description,
      hashtags: input.tags,
      status: input.privacy === "scheduled" ? "scheduled" : "approved",
    });
    if (project.renderPath && existsSync(project.renderPath)) {
      this.repos.clips.setRenderResult(longClip.id, {
        renderPath: project.renderPath,
        subtitleAssPath: null,
        encoderUsed: project.encoderUsed,
        status: input.privacy === "scheduled" ? "scheduled" : "rendered",
      });
    }

    const job = this.repos.publish.approveAndSchedule({
      clipId: longClip.id,
      target: "youtube",
      privacy: input.privacy,
      scheduledAt: input.scheduledAt ?? null,
      metadata: {
        title: input.title,
        description: input.description,
        tags: input.tags,
        categoryId: "20",
        thumbnailPath: winningThumb,
        madeForKids: false,
        chapters: project.chapters,
      },
    });

    if (input.dispatchNow) {
      return this.dispatchJob(job.id, { dryRun: false });
    }
    return job;
  }

  cancelJob(jobId: string): PublishJob {
    const job = this.repos.publish.getById(jobId);
    if (!job) throw new Error("PublishJob no encontrado");
    if (job.status === "published") {
      throw new Error("No se puede cancelar un trabajo que ya fue publicado.");
    }
    return this.repos.publish.updateStatus(jobId, "cancelled", { error: null })!;
  }

  /**
   * Ejecuta la subida real (o simulación `dryRun`) de un `PublishJob`:
   * 1) Si el clip aún no tiene MP4 renderizado, lo renderiza automáticamente con NVENC.
   * 2) Recupera tokens cifrados de `SecretVault`, sube el vídeo con progreso WebSocket y registra `externalUrl`.
   */
  async dispatchJob(jobId: string, opts: { dryRun?: boolean } = {}): Promise<PublishJob> {
    const job = this.repos.publish.getById(jobId);
    if (!job) throw new Error("PublishJob no encontrado");
    if (!job.approvedAt) {
      throw new Error("Seguridad ClipForge: el trabajo no tiene sello de aprobación humana (approvedAt).");
    }
    if (this.inFlightJobs.has(jobId)) {
      return job;
    }

    const clip = this.repos.clips.getById(job.clipId);
    if (!clip) throw new Error("El clip asociado al trabajo de publicación ya no existe.");

    const platform = TARGET_TO_PLATFORM[job.target];
    const adapter = this.adapters.get(platform);
    if (!adapter) throw new Error(`Sin adaptador para ${platform}`);

    this.inFlightJobs.add(jobId);
    const wsJob = this.repos.jobs.enqueue(
      "publish",
      { publishJobId: job.id, target: job.target, dryRun: Boolean(opts.dryRun) },
      clip.vodId,
      `Preparando publicación en ${job.target} (${job.privacy})...`,
    );

    try {
      this.repos.publish.updateStatus(job.id, "uploading", { error: null });
      this.events.broadcast({
        type: "job.updated",
        job: this.repos.jobs.updateProgress(wsJob.id, { status: "running", progress: 0.05 })!,
      });

      // 1) Asegurar que el MP4 está renderizado en disco
      let videoPath = clip.renderPath;
      if (!videoPath || !existsSync(videoPath)) {
        if (clip.kind === "chapter") {
          const lf = await this.renderer.renderLongform(clip.vodId);
          videoPath = lf.renderPath;
        } else {
          const vr = await this.renderer.renderVerticalClip(clip.id, { burnSubtitles: true });
          videoPath = vr.clip.renderPath;
        }
      }

      if (!videoPath || !existsSync(videoPath)) {
        throw new Error("No se pudo obtener el archivo MP4 renderizado para subir.");
      }

      // Modo Dry-Run: verifica render + metadatos + privacidad sin tocar la red externa
      if (opts.dryRun) {
        const finalStatus = job.privacy === "scheduled" ? "scheduled" : "published";
        const simulatedUrl = `https://studio.clipforge.local/dry-run/${platform}/${job.id}`;
        const updated = this.repos.publish.updateStatus(job.id, finalStatus, {
          externalId: `dryrun_${job.id.slice(0, 8)}`,
          externalUrl: simulatedUrl,
          error: null,
        })!;
        this.events.broadcast({
          type: "job.updated",
          job: this.repos.jobs.updateProgress(wsJob.id, {
            status: "succeeded",
            progress: 1,
            message: `Dry-Run verificado (${job.privacy}) sobre ${videoPath}`,
          })!,
        });
        return updated;
      }

      // 2) Obtener credenciales y tokens de la bóveda AES-256-GCM
      const client = this.connections.getClientCredentials(platform);
      const tokens = this.connections.getTokens(platform);
      if (!client || !tokens) {
        throw new Error(
          `La cuenta de ${platform.toUpperCase()} no está conectada. Configura OAuth en la pestaña Scheduler (o usa Dry-Run para probar).`,
        );
      }

      const result = await adapter.upload({
        job,
        videoPath,
        client,
        tokens,
        onTokenRefreshed: (accessToken, expiresAtEpochMs) => {
          this.connections.updateAccessToken(platform, accessToken, expiresAtEpochMs);
        },
        onProgress: (fraction, message) => {
          const upd = this.repos.jobs.updateProgress(wsJob.id, {
            progress: Math.min(0.99, Math.max(0.05, fraction)),
            message,
          });
          if (upd) this.events.broadcast({ type: "job.updated", job: upd });
        },
      });

      const finalStatus = result.nativeScheduled ? "scheduled" : "published";
      this.repos.clips.update(clip.id, { status: finalStatus === "scheduled" ? "scheduled" : "published" });

      const completed = this.repos.publish.updateStatus(job.id, finalStatus, {
        externalId: result.externalId,
        externalUrl: result.externalUrl,
        error: null,
      })!;

      this.events.broadcast({
        type: "job.updated",
        job: this.repos.jobs.updateProgress(wsJob.id, {
          status: "succeeded",
          progress: 1,
          message: `Subida completada en ${job.target}: ${result.externalUrl}`,
          result: { externalId: result.externalId, externalUrl: result.externalUrl },
        })!,
      });

      return completed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failed = this.repos.publish.updateStatus(job.id, "failed", { error: msg })!;
      this.events.broadcast({
        type: "job.updated",
        job: this.repos.jobs.updateProgress(wsJob.id, {
          status: "failed",
          message: `Fallo publicando en ${job.target}: ${msg}`,
          error: msg,
        })!,
      });
      return failed;
    } finally {
      this.inFlightJobs.delete(jobId);
    }
  }

  async processDueJobs(): Promise<void> {
    const due = this.repos.publish.listDueJobs(new Date().toISOString());
    for (const job of due) {
      // Si ya se subió a YouTube con `publishAt` nativo, tiene `externalId` y YouTube lo liberará solo
      if (job.status === "scheduled" && job.externalId) continue;
      if (job.attempts >= 3) continue;
      const platform = TARGET_TO_PLATFORM[job.target];
      if (!this.connections.getTokens(platform)) continue;
      await this.dispatchJob(job.id);
    }
  }
}

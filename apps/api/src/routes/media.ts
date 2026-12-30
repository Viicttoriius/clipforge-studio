import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Repositories } from "../db/repositories/index.js";
import type { MediaWorkerClient } from "../services/mediaWorkerClient.js";
import type { RenderAndLongformService } from "../services/renderService.js";

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".opus": "audio/ogg",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};

function sendFileWithRange(filePath: string, req: FastifyRequest, reply: FastifyReply) {
  const st = statSync(filePath);
  const total = st.size;
  const mime = MIME_BY_EXT[extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.range;

  if (!range) {
    reply.code(200).header("Content-Type", mime).header("Content-Length", total).header("Accept-Ranges", "bytes");
    return reply.send(createReadStream(filePath));
  }

  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!m) {
    return reply.code(416).header("Content-Range", `bytes */${total}`).send();
  }
  const start = m[1] ? Number(m[1]) : 0;
  const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
  if (start >= total || start > end) {
    return reply.code(416).header("Content-Range", `bytes */${total}`).send();
  }

  reply
    .code(206)
    .header("Content-Type", mime)
    .header("Content-Range", `bytes ${start}-${end}/${total}`)
    .header("Accept-Ranges", "bytes")
    .header("Content-Length", end - start + 1);
  return reply.send(createReadStream(filePath, { start, end }));
}

const LiveChatStartSchema = z.object({
  platform: z.enum(["twitch", "kick"]),
  channel: z.string().min(1).max(80),
  outputFolder: z.string().optional(),
});

const LiveChatStopSchema = z.object({
  sessionId: z.string().min(1),
});

export function registerMediaAndTimelineRoutes(
  app: FastifyInstance,
  config: AppConfig,
  repos: Repositories,
  worker: MediaWorkerClient,
  renderer: RenderAndLongformService,
): void {
  // Timeline completo de un VOD: waveform + mapa de calor Hype + silencios + ventanas + segmentos
  app.get("/api/vods/:id/timeline", async (req, reply) => {
    const { id } = req.params as { id: string };
    const vod = repos.vods.getById(id);
    if (!vod) return reply.code(404).send({ error: "not_found", message: "VOD no encontrado" });

    const assets = repos.vods.listAssets(id);
    const audioAsset = assets.find((a) => a.kind === "audio");
    const hasLocalVideo = Boolean(vod.localPath && existsSync(vod.localPath));
    const previewAudio =
      (audioAsset?.meta.previewAudioPath as string | undefined) ?? audioAsset?.path ?? null;
    const hasStreamableMedia = hasLocalVideo || Boolean(previewAudio && existsSync(previewAudio));

    return {
      vod,
      timeline: repos.timelines.getByVodId(id),
      hypeWindows: repos.hype.listByVod(id),
      clips: repos.clips.list({ vodId: id }),
      segments: repos.transcripts.listByVod(id),
      mediaKind: hasLocalVideo ? "video" : hasStreamableMedia ? "audio" : null,
    };
  });

  // Streaming local con soporte HTTP Range (206 Partial Content) para seek instantáneo en el Review Studio
  app.get("/api/vods/:id/stream", async (req, reply) => {
    const { id } = req.params as { id: string };
    const vod = repos.vods.getById(id);
    if (!vod) return reply.code(404).send({ error: "not_found", message: "VOD no encontrado" });

    let filePath: string | null = null;
    if (vod.localPath && existsSync(vod.localPath)) {
      filePath = vod.localPath;
    } else {
      const audioAsset = repos.vods.listAssets(id).find((a) => a.kind === "audio");
      const preview = audioAsset?.meta.previewAudioPath;
      if (typeof preview === "string" && existsSync(preview)) {
        filePath = preview;
      } else if (audioAsset && existsSync(audioAsset.path)) {
        filePath = audioAsset.path;
      }
    }

    if (!filePath) {
      return reply.code(404).send({ error: "media_not_ready", message: "Ejecuta primero la Ingesta Fase 1 de este VOD." });
    }
    return sendFileWithRange(filePath, req, reply);
  });

  // Streaming del MP4 vertical 9:16 ya renderizado (con subtítulos .ass quemados)
  app.get("/api/clips/:id/stream-render", async (req, reply) => {
    const { id } = req.params as { id: string };
    const clip = repos.clips.getById(id);
    if (!clip || !clip.renderPath || !existsSync(clip.renderPath)) {
      return reply.code(404).send({ error: "render_not_found", message: "Este clip aún no ha sido renderizado." });
    }
    return sendFileWithRange(clip.renderPath, req, reply);
  });

  // ── Pipeline de Capítulos Largos (YouTube 16:9) ──
  app.get("/api/vods/:id/longform", async (req, reply) => {
    const { id } = req.params as { id: string };
    const vod = repos.vods.getById(id);
    if (!vod) return reply.code(404).send({ error: "not_found", message: "VOD no encontrado" });
    return { project: repos.longform.getByVodId(id) };
  });

  app.post("/api/vods/:id/longform/plan", async (req) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({ minSilenceCutSec: z.number().min(2).max(60).default(5) })
      .parse(req.body ?? {});
    const project = await renderer.planLongform(id, body.minSilenceCutSec);
    return { project };
  });

  app.patch("/api/vods/:id/longform/thumbnail", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { index } = z.object({ index: z.number().int().min(0).max(9) }).parse(req.body);
    const updated = repos.longform.selectThumbnail(id, index);
    if (!updated) return reply.code(404).send({ error: "not_found", message: "Plan longform no encontrado" });
    return { project: updated };
  });

  app.post("/api/vods/:id/longform/render", async (req) => {
    const { id } = req.params as { id: string };
    const project = await renderer.renderLongform(id);
    return { project };
  });

  app.get("/api/vods/:id/longform/thumbnails/:idx", async (req, reply) => {
    const { id, idx } = req.params as { id: string; idx: string };
    const project = repos.longform.getByVodId(id);
    const thumb = project?.thumbnails.find((t) => t.index === Number(idx));
    if (!thumb || !existsSync(thumb.path)) {
      return reply.code(404).send({ error: "thumb_not_found", message: "Miniatura no encontrada" });
    }
    return sendFileWithRange(thumb.path, req, reply);
  });

  app.get("/api/vods/:id/longform/stream", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.longform.getByVodId(id);
    if (!project || !project.renderPath || !existsSync(project.renderPath)) {
      return reply.code(404).send({ error: "render_not_found", message: "El vídeo largo aún no se ha renderizado." });
    }
    return sendFileWithRange(project.renderPath, req, reply);
  });

  // Live Chat Recorder (Kick Pusher WS / Twitch IRC anónimo -> .jsonl junto a grabaciones OBS)
  app.get("/api/chat-listener", async () => ({
    sessions: await worker.listLiveChatSessions().catch(() => []),
  }));

  app.post("/api/chat-listener/start", async (req, reply) => {
    const body = LiveChatStartSchema.parse(req.body);
    const folder =
      body.outputFolder?.trim() ||
      repos.settings.get("storage").obsRecordingsDir ||
      repos.settings.get("kick").obsFolder ||
      join(config.dataDir, "chat-logs");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const outPath = resolve(folder, `${body.platform}_${body.channel.trim().toLowerCase()}_${stamp}.jsonl`);
    const session = await worker.startLiveChat(body.platform, body.channel, outPath);
    return reply.code(201).send(session);
  });

  app.post("/api/chat-listener/stop", async (req) => {
    const body = LiveChatStopSchema.parse(req.body);
    return worker.stopLiveChat(body.sessionId);
  });
}

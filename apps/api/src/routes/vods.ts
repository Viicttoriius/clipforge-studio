import {
  RegisterLocalVodSchema,
  ScanLocalFolderSchema,
  SyncKickSchema,
  SyncTwitchSchema,
  VodListQuerySchema,
} from "@clipforge/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Repositories } from "../db/repositories/index.js";
import type { EventBus } from "../lib/events.js";
import type { VodDiscoveryService } from "../services/vodDiscovery.js";
import type { PipelineRunner } from "../services/pipelineRunner.js";

const ImportUrlBodySchema = z.object({
  url: z.url(),
  game: z.string().max(120).nullable().optional(),
});

export function registerVodRoutes(
  app: FastifyInstance,
  repos: Repositories,
  discovery: VodDiscoveryService,
  pipeline: PipelineRunner,
  events: EventBus,
): void {
  app.get("/api/vods", async (req) => {
    const query = VodListQuerySchema.parse(req.query);
    return repos.vods.list(query);
  });

  app.get("/api/vods/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const vod = repos.vods.getById(id);
    if (!vod) return reply.code(404).send({ error: "not_found", message: "VOD no encontrado" });
    return {
      vod,
      assets: repos.vods.listAssets(id),
      hypeWindows: repos.hype.listByVod(id),
      clips: repos.clips.list({ vodId: id }),
    };
  });

  app.post("/api/vods/local/file", async (req, reply) => {
    const body = RegisterLocalVodSchema.parse(req.body);
    const vod = await discovery.registerLocalFile(body);
    return reply.code(201).send(vod);
  });

  app.post("/api/vods/local/scan", async (req) => {
    const body = ScanLocalFolderSchema.parse(req.body ?? {});
    return discovery.scanLocalFolder(body.folder, body.channel);
  });

  app.post("/api/vods/import-url", async (req, reply) => {
    const body = ImportUrlBodySchema.parse(req.body);
    const vod = await discovery.registerByUrl(body.url, body.game);
    return reply.code(201).send(vod);
  });

  app.post("/api/vods/sync/twitch", async (req) => {
    const body = SyncTwitchSchema.parse(req.body ?? {});
    const items = await discovery.syncTwitchChannel(body.channelLogin, body.limit);
    return { items, total: items.length };
  });

  app.post("/api/vods/sync/kick", async (req) => {
    const body = SyncKickSchema.parse(req.body ?? {});
    if (body.channelSlug) {
      repos.settings.patch({ kick: { channelSlug: body.channelSlug.trim() } });
    }
    const items = await discovery.syncKickChannel(body.channelSlug, body.limit);
    return { items, total: items.length };
  });

  // Ejecuta el pipeline completo de Fase 2 (Ingesta Fase 1 audio+chat -> faster-whisper -> Hype Score -> IA ±45s)
  app.post("/api/vods/:id/enqueue-ingest", async (req, reply) => {
    const { id } = req.params as { id: string };
    const vod = repos.vods.getById(id);
    if (!vod) return reply.code(404).send({ error: "not_found", message: "VOD no encontrado" });
    return pipeline.enqueuePhase1(id);
  });

  app.post("/api/vods/:id/rerun-ai", async (req, reply) => {
    const { id } = req.params as { id: string };
    const vod = repos.vods.getById(id);
    if (!vod) return reply.code(404).send({ error: "not_found", message: "VOD no encontrado" });
    return pipeline.rerunAiSelection(id);
  });

  app.delete("/api/vods/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = repos.vods.delete(id);
    if (!ok) return reply.code(404).send({ error: "not_found", message: "VOD no encontrado" });
    events.broadcast({ type: "vod.deleted", vodId: id });
    return { deleted: true };
  });
}

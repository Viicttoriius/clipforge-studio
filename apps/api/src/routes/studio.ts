import {
  ClipTrimSchema,
  ClipUpdateSchema,
  RenderVerticalRequestSchema,
  SceneTemplateCreateSchema,
  SceneTemplateUpdateSchema,
  SettingsPatchSchema,
} from "@clipforge/shared";
import type { FastifyInstance } from "fastify";
import type { Repositories } from "../db/repositories/index.js";
import type { RenderAndLongformService } from "../services/renderService.js";

export function registerSettingsAndStudioRoutes(
  app: FastifyInstance,
  repos: Repositories,
  renderer: RenderAndLongformService,
): void {
  // ── Settings ──
  app.get("/api/settings", async () => repos.settings.toPublic());

  app.patch("/api/settings", async (req) => {
    const patch = SettingsPatchSchema.parse(req.body);
    const updated = repos.settings.patch(patch);
    return repos.settings.toPublic(updated);
  });

  // ── Scene Templates (9:16) ──
  app.get("/api/templates", async () => ({ items: repos.templates.list() }));

  app.post("/api/templates", async (req, reply) => {
    const input = SceneTemplateCreateSchema.parse(req.body);
    return reply.code(201).send(repos.templates.create(input));
  });

  app.patch("/api/templates/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = SceneTemplateUpdateSchema.parse(req.body);
    const updated = repos.templates.update(id, patch);
    if (!updated) return reply.code(404).send({ error: "not_found", message: "Plantilla no encontrada" });
    return updated;
  });

  app.delete("/api/templates/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = repos.templates.delete(id);
    if (!ok) return reply.code(404).send({ error: "not_found", message: "Plantilla no encontrada" });
    return { deleted: true };
  });

  // ── Clips & Review Studio ──
  app.get("/api/clips", async (req) => {
    const q = req.query as { vodId?: string; status?: string };
    return {
      items: repos.clips.list({
        vodId: q.vodId,
        status: q.status as Parameters<Repositories["clips"]["list"]>[0] extends { status?: infer S } ? S : never,
      }),
    };
  });

  app.patch("/api/clips/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = ClipUpdateSchema.parse(req.body);
    const updated = repos.clips.update(id, patch);
    if (!updated) return reply.code(404).send({ error: "not_found", message: "Clip no encontrado" });
    return updated;
  });

  app.post("/api/clips/:id/trim", async (req, reply) => {
    const { id } = req.params as { id: string };
    const delta = ClipTrimSchema.parse(req.body);
    const updated = repos.clips.trim(id, delta);
    if (!updated) return reply.code(404).send({ error: "not_found", message: "Clip no encontrado" });
    return updated;
  });

  app.post("/api/clips/:id/render-vertical", async (req) => {
    const { id } = req.params as { id: string };
    const body = RenderVerticalRequestSchema.parse(req.body ?? {});
    return renderer.renderVerticalClip(id, body);
  });

  app.get("/api/jobs", async () => ({ items: repos.jobs.listRecent(50) }));
}

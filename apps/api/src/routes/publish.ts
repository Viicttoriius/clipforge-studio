import {
  ApproveAndScheduleSchema,
  ApproveLongformPublishSchema,
  PlatformOAuthConfigInputSchema,
  PublishPlatformIdSchema,
} from "@clipforge/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Repositories } from "../db/repositories/index.js";
import type { PublishSchedulerService } from "../services/publishScheduler.js";

function renderOAuthCallbackHtml(ok: boolean, title: string, detail: string): string {
  const accent = ok ? "#10b981" : "#f43f5e";
  const safeTitle = title.replace(/[<>&"]/g, "");
  const safeDetail = detail.replace(/[<>&"]/g, "");
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"/><title>ClipForge OAuth</title></head>
<body style="background:#0B0D10;color:#E6EAF0;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
  <div style="background:#11141A;border:1px solid #1E2430;border-top:3px solid ${accent};border-radius:10px;padding:28px 34px;max-width:460px;text-align:center">
    <div style="font-size:16px;font-weight:600;margin-bottom:8px">${safeTitle}</div>
    <div style="font-size:13px;color:#9CA3AF;line-height:1.5">${safeDetail}</div>
    <div style="margin-top:18px;font-size:11px;color:#6B7280">Ya puedes cerrar esta pestaña y volver a ClipForge Studio.</div>
  </div>
</body></html>`;
}

export function registerPublishAndOAuthRoutes(
  app: FastifyInstance,
  repos: Repositories,
  scheduler: PublishSchedulerService,
): void {
  // ── Conexiones OAuth (bóveda cifrada AES-256-GCM) ──
  app.get("/api/oauth/connections", async () => ({
    items: scheduler.listConnections(),
  }));

  app.post("/api/oauth/:platform/config", async (req) => {
    const platform = PublishPlatformIdSchema.parse((req.params as { platform: string }).platform);
    const body = PlatformOAuthConfigInputSchema.parse(req.body);
    return {
      items: scheduler.saveOAuthClient(platform, body.clientId, body.clientSecret),
    };
  });

  app.post("/api/oauth/:platform/start", async (req) => {
    const platform = PublishPlatformIdSchema.parse((req.params as { platform: string }).platform);
    return scheduler.beginOAuthFlow(platform);
  });

  app.post("/api/oauth/:platform/disconnect", async (req) => {
    const platform = PublishPlatformIdSchema.parse((req.params as { platform: string }).platform);
    const body = z.object({ removeClient: z.boolean().default(false) }).parse(req.body ?? {});
    return { items: scheduler.disconnectPlatform(platform, body.removeClient) };
  });

  app.get("/api/oauth/:platform/callback", async (req, reply) => {
    const platformParsed = PublishPlatformIdSchema.safeParse((req.params as { platform: string }).platform);
    const query = req.query as { code?: string; state?: string; error?: string };
    reply.header("Content-Type", "text/html; charset=utf-8");

    if (!platformParsed.success) {
      return reply.code(400).send(renderOAuthCallbackHtml(false, "Plataforma inválida", "Ruta OAuth desconocida."));
    }
    if (query.error) {
      return reply
        .code(400)
        .send(renderOAuthCallbackHtml(false, "Autorización denegada", `El proveedor devolvió: ${query.error}`));
    }
    if (!query.code || !query.state) {
      return reply
        .code(400)
        .send(renderOAuthCallbackHtml(false, "Parámetros incompletos", "Faltan code o state en el callback OAuth."));
    }

    try {
      const accountName = await scheduler.completeOAuthCallback(platformParsed.data, query.code, query.state);
      return reply.send(
        renderOAuthCallbackHtml(
          true,
          `¡${platformParsed.data.toUpperCase()} conectado!`,
          `Cuenta autenticada como ${accountName}. Tus tokens se han cifrado con AES-256-GCM en la bóveda local.`,
        ),
      );
    } catch (err) {
      return reply
        .code(400)
        .send(
          renderOAuthCallbackHtml(
            false,
            "Error completando OAuth",
            err instanceof Error ? err.message : String(err),
          ),
        );
    }
  });

  // ── Trabajos de Publicación y Programación ──
  app.get("/api/publish-jobs", async () => ({ items: repos.publish.list(150) }));

  app.post("/api/publish-jobs/approve", async (req, reply) => {
    const body = ApproveAndScheduleSchema.parse(req.body);
    const job = await scheduler.approveClipPublish(body);
    return reply.code(201).send(job);
  });

  app.post("/api/publish-jobs/approve-longform", async (req, reply) => {
    const body = ApproveLongformPublishSchema.parse(req.body);
    const job = await scheduler.approveLongformPublish(body);
    return reply.code(201).send(job);
  });

  app.post("/api/publish-jobs/:id/dispatch", async (req) => {
    const { id } = req.params as { id: string };
    const q = req.query as { dryRun?: string };
    return scheduler.dispatchJob(id, { dryRun: q.dryRun === "1" || q.dryRun === "true" });
  });

  app.post("/api/publish-jobs/:id/cancel", async (req) => {
    const { id } = req.params as { id: string };
    return scheduler.cancelJob(id);
  });
}

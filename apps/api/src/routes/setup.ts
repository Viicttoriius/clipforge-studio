import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { SetupAndAuthService, InstallableToolId } from "../services/setupManager.js";

const PullModelBodySchema = z.object({
  model: z.string().min(1).max(120),
  setAsDefaultFor: z.enum(["text", "vision"]).optional(),
});

const InstallToolBodySchema = z.object({
  toolId: z.enum(["ffmpeg", "yt_dlp", "twitch_downloader", "ollama", "copilot"]),
});

export function registerSetupRoutes(app: FastifyInstance, setup: SetupAndAuthService): void {
  // ── GitHub Copilot Login & Catálogo de Modelos ──
  app.get("/api/setup/copilot/models", async () => setup.getCopilotCatalog());

  app.post("/api/setup/copilot/login", async () => setup.startCopilotLogin());

  app.post("/api/setup/copilot/terminal-login", async () => setup.openInteractiveTerminalForTool("copilot"));

  app.post("/api/setup/copilot/logout", async () => {
    await setup.logoutCopilot();
    return { ok: true };
  });

  // ── Google Antigravity Login & Cuota ──
  app.get("/api/setup/antigravity/status", async () => setup.getAntigravityStatus());

  app.post("/api/setup/antigravity/login", async () => setup.openInteractiveTerminalForTool("agy"));

  // ── Ollama Daemon & Tienda de Modelos ──
  app.get("/api/setup/ollama/catalog", async () => setup.getOllamaCatalog());

  app.post("/api/setup/ollama/start", async () => setup.startOllamaDaemon());

  app.post("/api/setup/ollama/pull", async (req, reply) => {
    const body = PullModelBodySchema.parse(req.body);
    const job = await setup.pullOllamaModel(body.model, body.setAsDefaultFor);
    return reply.code(202).send(job);
  });

  app.delete("/api/setup/ollama/models/:name", async (req) => {
    const { name } = req.params as { name: string };
    await setup.deleteOllamaModel(decodeURIComponent(name));
    return { deleted: true };
  });

  // ── Auto-instalador de herramientas ──
  app.post("/api/setup/install-tool", async (req, reply) => {
    const body = InstallToolBodySchema.parse(req.body);
    const job = setup.startToolInstall(body.toolId as InstallableToolId);
    return reply.code(202).send(job);
  });
}

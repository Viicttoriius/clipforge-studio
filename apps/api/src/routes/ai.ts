import { AIRequestSchema } from "@clipforge/shared";
import type { FastifyInstance } from "fastify";
import type { Repositories } from "../db/repositories/index.js";
import { AllAIProvidersFailedError, type AIProviderRouter } from "../providers/ai/router.js";

export function registerAIRoutes(app: FastifyInstance, router: AIProviderRouter, repos: Repositories): void {
  app.post("/api/ai/execute", async (req, reply) => {
    const parsed = AIRequestSchema.parse(req.body);
    try {
      return await router.execute(parsed);
    } catch (err) {
      if (err instanceof AllAIProvidersFailedError) {
        return reply.code(502).send({
          error: "all_ai_providers_failed",
          message: err.message,
          details: { task: err.task, attempts: err.attempts },
        });
      }
      throw err;
    }
  });

  app.get("/api/ai/usage", async (req) => {
    const q = req.query as { hours?: string; limit?: string };
    const hours = Math.min(720, Math.max(1, Number(q.hours ?? 24) || 24));
    const limit = Math.min(500, Math.max(1, Number(q.limit ?? 50) || 50));
    return {
      sinceHours: hours,
      summary: repos.aiUsage.summarize(hours),
      recent: repos.aiUsage.listRecent(limit),
      routing: repos.settings.get("ai"),
    };
  });
}

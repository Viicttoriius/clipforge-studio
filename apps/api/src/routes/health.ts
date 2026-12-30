import type { FastifyInstance } from "fastify";
import type { Repositories } from "../db/repositories/index.js";
import type { SystemHealthService } from "../services/health.js";

export function registerHealthRoutes(
  app: FastifyInstance,
  healthService: SystemHealthService,
  repos: Repositories,
): void {
  app.get("/api/health", async (req) => {
    const query = req.query as { cached?: string };
    if (query.cached === "1") {
      const latest = repos.healthSnapshots.getLatest();
      if (latest) return latest;
    }
    return healthService.runAll();
  });
}

import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import type { AppConfig } from "./config.js";
import { createRepositories, openDatabase, PlatformConnectionRepository, type DB, type Repositories } from "./db/index.js";
import { EventBus } from "./lib/events.js";
import { SecretVault } from "./lib/secretVault.js";
import { createAIRouter, type AIProviderRouter } from "./providers/ai/index.js";
import { registerAIRoutes } from "./routes/ai.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerMediaAndTimelineRoutes } from "./routes/media.js";
import { registerPublishAndOAuthRoutes } from "./routes/publish.js";
import { registerSetupRoutes } from "./routes/setup.js";
import { registerSettingsAndStudioRoutes } from "./routes/studio.js";
import { registerVodRoutes } from "./routes/vods.js";
import { SystemHealthService } from "./services/health.js";
import { MediaWorkerClient } from "./services/mediaWorkerClient.js";
import { PipelineRunner } from "./services/pipelineRunner.js";
import { PublishSchedulerService } from "./services/publishScheduler.js";
import { RenderAndLongformService } from "./services/renderService.js";
import { SetupAndAuthService } from "./services/setupManager.js";
import { VodDiscoveryService } from "./services/vodDiscovery.js";

export interface AppServer {
  readonly app: FastifyInstance;
  readonly db: DB;
  readonly repos: Repositories;
  readonly aiRouter: AIProviderRouter;
  readonly healthService: SystemHealthService;
  readonly pipeline: PipelineRunner;
  readonly renderer: RenderAndLongformService;
  readonly scheduler: PublishSchedulerService;
  readonly vault: SecretVault;
  readonly events: EventBus;
  close(): Promise<void>;
}

export async function buildServer(config: AppConfig): Promise<AppServer> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
    },
  });

  const { db, appliedMigrations } = openDatabase(config.dbPath);
  if (appliedMigrations.length > 0) {
    app.log.info({ appliedMigrations, dbPath: config.dbPath }, "Migraciones SQLite aplicadas");
  }

  const vault = new SecretVault(db, config.dataDir);
  const repos = createRepositories(db, vault);
  const connections = repos.connections ?? new PlatformConnectionRepository(db, vault);
  const events = new EventBus();
  const aiRouter = createAIRouter(repos, config.tmpDir, events);
  const healthService = new SystemHealthService(config, repos, aiRouter, events);
  const discovery = new VodDiscoveryService(repos, events);
  const workerClient = new MediaWorkerClient(repos.settings);
  const pipeline = new PipelineRunner(config, repos, workerClient, aiRouter, events);
  const renderer = new RenderAndLongformService(config, repos, workerClient, aiRouter, events);
  const scheduler = new PublishSchedulerService(config, repos, connections, renderer, events);
  const setup = new SetupAndAuthService(config, repos, aiRouter, healthService, events);

  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin || config.allowedOrigins.includes(origin) || origin.startsWith("http://localhost:") || origin.startsWith("http://127.0.0.1:")) {
        cb(null, true);
        return;
      }
      cb(new Error(`Origin no permitido por CORS local: ${origin}`), false);
    },
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
  });

  await app.register(websocket);

  app.get("/ws", { websocket: true }, (socket) => {
    events.attach(socket);
    socket.send(
      JSON.stringify({
        type: "hello",
        serverVersion: config.version,
        at: new Date().toISOString(),
      }),
    );
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: "validation_error",
        message: err.issues.map((i) => `${i.path.join(".") || "<body >"}: ${i.message}`).join("; "),
        details: err.issues,
      });
    }
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === "number"
        ? (err as { statusCode: number }).statusCode
        : 500;
    const message = err instanceof Error ? err.message : "Error interno del servidor";
    app.log.error({ err }, message);
    return reply.code(statusCode >= 400 && statusCode < 600 ? statusCode : 500).send({
      error: "server_error",
      message,
    });
  });

  registerHealthRoutes(app, healthService, repos);
  registerVodRoutes(app, repos, discovery, pipeline, events);
  registerMediaAndTimelineRoutes(app, config, repos, workerClient, renderer);
  registerAIRoutes(app, aiRouter, repos);
  registerSettingsAndStudioRoutes(app, repos, renderer);
  registerPublishAndOAuthRoutes(app, repos, scheduler);
  registerSetupRoutes(app, setup);

  const close = async () => {
    scheduler.stopBackgroundTicker();
    await app.close();
    await aiRouter.dispose();
    db.close();
  };

  return { app, db, repos, aiRouter, healthService, pipeline, renderer, scheduler, vault, events, close };
}

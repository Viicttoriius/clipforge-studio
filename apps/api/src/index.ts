import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const server = await buildServer(config);

  const shutdown = async (signal: string) => {
    server.app.log.info({ signal }, "Cerrando ClipForge API...");
    await server.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await server.app.listen({ host: config.host, port: config.port });
  server.scheduler.startBackgroundTicker(30_000);
  server.app.log.info(
    { url: `http://${config.host}:${config.port}`, dbPath: config.dbPath },
    "ClipForge Studio API operativa",
  );
}

main().catch((err) => {
  console.error("Fallo fatal al iniciar ClipForge API:", err);
  process.exit(1);
});

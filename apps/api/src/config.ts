import { mkdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join, resolve } from "node:path";
import { API_DEFAULT_PORT } from "@clipforge/shared";

export interface AppConfig {
  readonly host: string;
  readonly port: number;
  readonly dataDir: string;
  readonly dbPath: string;
  readonly tmpDir: string;
  readonly logLevel: string;
  readonly version: string;
  readonly allowedOrigins: readonly string[];
}

/** Directorio de datos por usuario y SO (nunca dentro del repo, nunca hardcodeado). */
function defaultDataDir(): string {
  const appFolder = "ClipForgeStudio";
  switch (platform()) {
    case "win32":
      return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), appFolder);
    case "darwin":
      return join(homedir(), "Library", "Application Support", appFolder);
    default:
      return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), appFolder);
  }
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`Puerto inválido: ${raw}`);
  return n;
}

export function loadConfig(): AppConfig {
  const dataDir = resolve(process.env.CLIPFORGE_DATA_DIR ?? defaultDataDir());
  const tmpDir = join(dataDir, "tmp");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(tmpDir, { recursive: true });
  return {
    host: process.env.CLIPFORGE_API_HOST ?? "127.0.0.1",
    port: parsePort(process.env.CLIPFORGE_API_PORT, API_DEFAULT_PORT),
    dataDir,
    dbPath: join(dataDir, "clipforge.sqlite"),
    tmpDir,
    logLevel: process.env.CLIPFORGE_LOG_LEVEL ?? "info",
    version: process.env.npm_package_version ?? "0.1.0",
    // Renderer en dev (Vite) y en producción (file:// → Origin "null").
    allowedOrigins: (process.env.CLIPFORGE_ALLOWED_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173,null")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

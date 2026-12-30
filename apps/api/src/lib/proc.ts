import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "cross-spawn";

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  stdin?: string;
  maxBytes?: number;
}

export interface ExecResult {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  notFound: boolean;
  durationMs: number;
  errorMessage: string | null;
}

const WIN_EXTS = process.platform === "win32" ? [".exe", ".cmd", ".bat", ".ps1", ""] : [""];

function extraToolDirs(): string[] {
  const dirs: string[] = [];

  // 1) Binario oficial de Google Antigravity CLI (`~/.gemini/bin/agy`)
  const agyDir = join(homedir(), ".gemini", "bin");
  if (existsSync(agyDir)) dirs.push(agyDir);

  // 2) Directorio gestionado por ClipForge Studio para herramientas auto-instaladas (ej. TwitchDownloaderCLI)
  const appBinWin = process.env.APPDATA ? join(process.env.APPDATA, "ClipForgeStudio", "bin") : null;
  const appBinOverride = process.env.CLIPFORGE_DATA_DIR ? join(process.env.CLIPFORGE_DATA_DIR, "bin") : null;
  for (const d of [appBinOverride, appBinWin]) {
    if (d && existsSync(d)) dirs.push(d);
  }

  // 3) En Windows, ubicación estándar de Ollama y shims de usuario de WinGet
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const ollamaDir = join(process.env.LOCALAPPDATA, "Programs", "Ollama");
    if (existsSync(ollamaDir)) dirs.push(ollamaDir);
    const wingetLinks = join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links");
    if (existsSync(wingetLinks)) dirs.push(wingetLinks);
    const wingetPkgs = join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Packages");
    if (existsSync(wingetPkgs)) {
      try {
        for (const entry of readdirSync(wingetPkgs)) {
          if (entry.startsWith("Gyan.FFmpeg") || entry.startsWith("yt-dlp")) {
            const pkgRoot = join(wingetPkgs, entry);
            if (existsSync(join(pkgRoot, "yt-dlp.exe"))) dirs.push(pkgRoot);
            for (const sub of readdirSync(pkgRoot)) {
              const binDir = join(pkgRoot, sub, "bin");
              if (existsSync(binDir)) dirs.push(binDir);
            }
          }
        }
      } catch {
        // ignorar permisos de lectura parciales
      }
    }
  }
  return dirs;
}

/** Devuelve el `python.exe` firmado por PSF del `.venv` de `services/media-worker` si existe. */
export function resolveWorkerPython(): string | null {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const py =
    process.platform === "win32"
      ? join(repoRoot, "services", "media-worker", ".venv", "Scripts", "python.exe")
      : join(repoRoot, "services", "media-worker", ".venv", "bin", "python");
  return existsSync(py) ? py : null;
}

/**
 * Localiza un ejecutable en una ruta configurada por el usuario o en `PATH` (+ shims locales), sin hardcodear rutas.
 */
export function resolveBinary(configuredPath: string | null | undefined, binaryNames: readonly string[]): string | null {
  if (configuredPath && configuredPath.trim().length > 0) {
    const trimmed = configuredPath.trim();
    return existsSync(trimmed) ? trimmed : null;
  }
  const pathEnv = process.env.PATH ?? "";
  const dirs = [...pathEnv.split(delimiter).filter(Boolean), ...extraToolDirs()];
  for (const name of binaryNames) {
    for (const dir of dirs) {
      for (const ext of WIN_EXTS) {
        const candidate = join(dir, `${name}${ext}`);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

/**
 * Ejecuta un subproceso externo sin shell arbitrario (`cross-spawn`), con timeout estricto y captura acotada.
 * En Windows, si el binario resuelto es `.ps1` (ej. `copilot.ps1` instalado vía npm), lo invoca mediante `pwsh`/`powershell` con `-NoProfile -File`.
 */
export function runProcess(command: string, args: readonly string[], opts: ExecOptions = {}): Promise<ExecResult> {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxBytes = opts.maxBytes ?? 4 * 1024 * 1024;

  let actualCmd = command;
  let actualArgs = [...args];
  if (process.platform === "win32" && command.toLowerCase().endsWith(".ps1")) {
    const pwsh = resolveBinary(null, ["pwsh", "powershell"]) ?? "powershell.exe";
    actualCmd = pwsh;
    actualArgs = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", command, ...args];
  }

  return new Promise<ExecResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let notFound = false;
    let settled = false;

    const finish = (exitCode: number | null, errorMessage: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        command,
        exitCode,
        stdout,
        stderr,
        timedOut,
        notFound,
        durationMs: Date.now() - started,
        errorMessage,
      });
    };

    let child;
    try {
      child = spawn(actualCmd, actualArgs, {
        cwd: opts.cwd,
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (syncErr) {
      const err = syncErr as NodeJS.ErrnoException;
      if (err.code === "ENOENT") notFound = true;
      finish(null, err.message);
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // ignorar si ya murió
      }
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < maxBytes) stdout += chunk.toString("utf8");
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < maxBytes) stderr += chunk.toString("utf8");
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") notFound = true;
      finish(null, err.message);
    });

    child.on("close", (code: number | null) => {
      finish(code, timedOut ? `Timeout tras ${timeoutMs}ms` : null);
    });

    if (opts.stdin !== undefined && child.stdin) {
      child.stdin.write(opts.stdin);
      child.stdin.end();
    } else {
      child.stdin?.end();
    }
  });
}

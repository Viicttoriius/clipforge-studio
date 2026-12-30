import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = process.env.CLIPFORGE_WORKER_PORT ?? "4318";
const host = process.env.CLIPFORGE_WORKER_HOST ?? "127.0.0.1";

const venvPython =
  process.platform === "win32"
    ? join(root, ".venv", "Scripts", "python.exe")
    : join(root, ".venv", "bin", "python");

function ensureSignedVenv() {
  if (existsSync(venvPython)) return venvPython;

  // Usamos `python -m venv` sobre el intérprete CPython firmado por PSF (evita bloqueos de Windows Smart App Control)
  const findPy = spawnSync("uv", ["python", "find", "3.12"], { cwd: root, encoding: "utf8", windowsHide: true });
  const basePy = findPy.status === 0 && findPy.stdout.trim() ? findPy.stdout.trim() : "python";

  console.log(`[media-worker] Inicializando entorno Python firmado con ${basePy}...`);
  const mk = spawnSync(basePy, ["-m", "venv", ".venv", "--without-pip"], { cwd: root, stdio: "inherit" });
  if (mk.status === 0 && existsSync(venvPython)) {
    spawnSync("uv", ["pip", "install", "--python", venvPython, "-e", "."], { cwd: root, stdio: "inherit" });
    return venvPython;
  }
  return basePy;
}

const py = ensureSignedVenv();
const child = spawn(py, ["-m", "uvicorn", "app.main:app", "--host", host, "--port", port], {
  cwd: root,
  stdio: "inherit",
  windowsHide: true,
});

child.on("error", (err) => {
  console.error(`[media-worker] Error al iniciar (${py}): ${err.message}`);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 0));

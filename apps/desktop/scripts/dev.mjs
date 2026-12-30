import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(desktopRoot, "package.json"));

// 1) Si el binario de Electron aún no fue descargado por postinstall, ejecutarlo una vez
const electronPkgJson = require.resolve("electron/package.json");
const electronDir = dirname(electronPkgJson);
if (!existsSync(join(electronDir, "path.txt"))) {
  console.log("[desktop] Descargando binario de Electron por primera vez...");
  const r = spawnSync(process.execPath, [join(electronDir, "install.js")], {
    cwd: electronDir,
    stdio: "inherit",
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// 2) Limpiar ELECTRON_RUN_AS_NODE heredada de IDEs basados en Electron (Antigravity / VS Code)
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

// 3) Pasar stdin como 'pipe' abierto evita `Error: spawn UNKNOWN` en Windows cuando corre bajo `concurrently`
const electronViteCli = resolve(dirname(require.resolve("electron-vite/package.json")), "bin/electron-vite.js");
const child = spawn(process.execPath, [electronViteCli, "dev"], {
  cwd: desktopRoot,
  env,
  stdio: ["pipe", "inherit", "inherit"],
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    if (!child.killed) child.kill(sig);
  });
}

child.on("exit", (code) => process.exit(code ?? 0));

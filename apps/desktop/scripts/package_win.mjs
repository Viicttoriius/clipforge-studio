import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(desktopRoot, "../..");
const apiRoot = join(repoRoot, "apps", "api");
const workerRoot = join(repoRoot, "services", "media-worker");
const stageRoot = join(desktopRoot, "stage");

const desktopRequire = createRequire(join(desktopRoot, "package.json"));

function run(cmd, args, cwd = desktopRoot, extraEnv = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
  if (res.status !== 0) {
    throw new Error(`Comando falló (${cmd} ${args.join(" ")}): exit ${res.status}`);
  }
}

console.log("1/4 Compilando Electron Main, Preload y Renderer (Vite)...");
const electronViteCli = resolve(dirname(desktopRequire.resolve("electron-vite/package.json")), "bin/electron-vite.js");
run(process.execPath, [electronViteCli, "build"]);

console.log("2/4 Preparando bundle autónomo del Orquestador API + SQLite...");
rmSync(stageRoot, { recursive: true, force: true });
const stageApi = join(stageRoot, "api");
const stageRuntime = join(stageRoot, "runtime");
const stageWorker = join(stageRoot, "media-worker");
mkdirSync(join(stageApi, "node_modules"), { recursive: true });
mkdirSync(stageRuntime, { recursive: true });
mkdirSync(stageWorker, { recursive: true });

const { buildSync } = desktopRequire("esbuild");
buildSync({
  entryPoints: [join(apiRoot, "src", "index.ts")],
  outfile: join(stageApi, "server.mjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: {
    js: 'import { createRequire as __cfCreateRequire } from "node:module"; const require = __cfCreateRequire(import.meta.url);',
  },
  external: ["better-sqlite3", "koffi", "@microsoft/copilot-sdk"],
});

writeFileSync(
  join(stageApi, "package.json"),
  JSON.stringify({ name: "clipforge-api-embedded", private: true, type: "module" }, null, 2),
);

cpSync(join(apiRoot, "src", "db", "migrations"), join(stageApi, "migrations"), { recursive: true });

// Copiar módulos nativos/externos y sus dependencias directas resolviendo symlinks de pnpm (compatible con packages con `exports` cerrado)
function copyPkgFromNodeModules(pkgName, baseNodeModulesDir) {
  const candidate = join(baseNodeModulesDir, ...pkgName.split("/"));
  if (!existsSync(candidate)) return null;
  const realSrc = realpathSync(candidate);
  const dstDir = join(stageApi, "node_modules", ...pkgName.split("/"));
  if (!existsSync(dstDir)) {
    mkdirSync(dirname(dstDir), { recursive: true });
    cpSync(realSrc, dstDir, { recursive: true, dereference: true });
  }
  // En el virtual store de pnpm (`node_modules/.pnpm/<pkg>/node_modules/<pkg>`), los hermanos viven en `dirname(realSrc)` (o un nivel arriba si tiene scope `@scope/pkg`)
  return pkgName.startsWith("@") ? resolve(realSrc, "../..") : resolve(realSrc, "..");
}

const apiNm = join(apiRoot, "node_modules");
const sqlitePeers = copyPkgFromNodeModules("better-sqlite3", apiNm);
if (sqlitePeers) {
  const bindingsPeers = copyPkgFromNodeModules("bindings", sqlitePeers);
  if (bindingsPeers) copyPkgFromNodeModules("file-uri-to-path", bindingsPeers);
}

const sdkPeers = copyPkgFromNodeModules("@microsoft/copilot-sdk", apiNm);
if (sdkPeers) {
  const koffiPeers = copyPkgFromNodeModules("koffi", sdkPeers);
  void koffiPeers;
  copyPkgFromNodeModules("lossless-json", sdkPeers);
  const rpcPeers = copyPkgFromNodeModules("vscode-jsonrpc", sdkPeers);
  void rpcPeers;
  copyPkgFromNodeModules("zod", sdkPeers);
  copyPkgFromNodeModules("@microsoft/copilot-sdk-win32-x64", sdkPeers);
}

console.log("3/4 Empaquetando Runtime Node firmado + Media Worker Python...");
cpSync(process.execPath, join(stageRuntime, process.platform === "win32" ? "node.exe" : "node"));
cpSync(join(workerRoot, "app"), join(stageWorker, "app"), { recursive: true });
cpSync(join(workerRoot, "scripts"), join(stageWorker, "scripts"), { recursive: true });
cpSync(join(workerRoot, "pyproject.toml"), join(stageWorker, "pyproject.toml"));

console.log("4/5 Empaquetando directorio autónomo con electron-builder (conservando firmas Authenticode)...");
const builderCli = resolve(dirname(desktopRequire.resolve("electron-builder/package.json")), "cli.js");
rmSync(join(desktopRoot, "release"), { recursive: true, force: true });
run(process.execPath, [builderCli, "--win", "dir", "--config", "electron-builder.yml"], desktopRoot, {
  CSC_IDENTITY_AUTO_DISCOVERY: "false",
});

// electron-builder filtra por diseño subcarpetas llamadas `node_modules` dentro de extraResources;
// copiamos `stage/api` directamente a `win-unpacked/resources/api` antes de que Inno Setup construya el .exe
cpSync(stageApi, join(desktopRoot, "release", "win-unpacked", "resources", "api"), {
  recursive: true,
  force: true,
});

const desktopPkg = JSON.parse(readFileSync(join(desktopRoot, "package.json"), "utf8"));
const appVersion = desktopPkg.version || "0.5.0";
const exeFileName = `ClipForge-Studio-Setup-${appVersion}.exe`;

console.log(`5/5 Compilando instalador completo ${exeFileName} con Inno Setup 6...`);
const isccCandidates = [
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "Inno Setup 6", "ISCC.exe") : "",
  "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
  "C:\\Program Files\\Inno Setup 6\\ISCC.exe",
].filter(Boolean);
const iscc = isccCandidates.find((p) => existsSync(p)) ?? "ISCC.exe";
run(iscc, [`/DMyAppVersion=${appVersion}`, join(desktopRoot, "build", "installer.iss")], desktopRoot);

const finalExePath = join(desktopRoot, "release", exeFileName);
const sha256 = createHash("sha256").update(readFileSync(finalExePath)).digest("hex");
writeFileSync(`${finalExePath}.sha256`, `${sha256}  ${exeFileName}\n`, "utf8");

console.log(`¡Instalador y checksum SHA-256 generados con éxito en apps/desktop/release/${exeFileName}!`);

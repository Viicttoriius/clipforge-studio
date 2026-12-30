import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { GitHubAutoUpdater } from "./updater.js";

const managedChildren: ChildProcess[] = [];
let autoUpdater: GitHubAutoUpdater | null = null;

// Fuerza renderizado nítido High-DPI y subpíxel ClearType LCD en Windows (evita texto borroso en escalas 125%/150%)
app.commandLine.appendSwitch("high-dpi-support", "1");
app.commandLine.appendSwitch("lcd-text-aa");
app.commandLine.appendSwitch("force-color-profile", "srgb");

function isSafeExternalUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

async function isHttpAlive(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1_200) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * En la versión instalada (.exe empaquetado), Electron inicia y supervisa automáticamente
 * el Orquestador Fastify + SQLite (:4317) y el Media Worker Python (:4318).
 */
async function ensurePackagedServices(): Promise<void> {
  if (!app.isPackaged) return;

  const resDir = process.resourcesPath;
  const embeddedNode = join(resDir, "runtime", process.platform === "win32" ? "node.exe" : "node");
  const nodeBin = existsSync(embeddedNode) ? embeddedNode : "node";

  const apiServer = join(resDir, "api", "server.mjs");
  const migrationsDir = join(resDir, "api", "migrations");
  if (existsSync(apiServer) && !(await isHttpAlive("http://127.0.0.1:4317/api/health?cached=1"))) {
    const apiProc = spawn(nodeBin, [apiServer], {
      cwd: join(resDir, "api"),
      env: {
        ...process.env,
        CLIPFORGE_MIGRATIONS_DIR: migrationsDir,
      },
      stdio: "ignore",
      windowsHide: true,
    });
    managedChildren.push(apiProc);
  }

  const workerLauncher = join(resDir, "media-worker", "scripts", "run_dev.mjs");
  if (existsSync(workerLauncher) && !(await isHttpAlive("http://127.0.0.1:4318/health"))) {
    const workerProc = spawn(nodeBin, [workerLauncher], {
      cwd: join(resDir, "media-worker"),
      env: process.env,
      stdio: "ignore",
      windowsHide: true,
    });
    managedChildren.push(workerProc);
  }

  for (let i = 0; i < 20; i++) {
    if (await isHttpAlive("http://127.0.0.1:4317/api/settings")) break;
    await new Promise((r) => setTimeout(r, 300));
  }
}

function stopManagedServices(): void {
  for (const child of managedChildren) {
    try {
      if (!child.killed) child.kill();
    } catch {
      // ignorar
    }
  }
  managedChildren.length = 0;
}

function resolveWindowIcon(): string | undefined {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, "icon.ico"), join(process.resourcesPath, "icon.png")]
    : [
        join(__dirname, "../../build/icon.ico"),
        join(__dirname, "../../build/icon.png"),
      ];
  return candidates.find((p) => existsSync(p));
}

function registerIpcHandlers(): void {
  ipcMain.handle("dialog:pick-video", async () => {
    const res = await dialog.showOpenDialog({
      title: "Seleccionar grabación de vídeo",
      properties: ["openFile"],
      filters: [{ name: "Vídeo", extensions: ["mp4", "mkv", "mov", "ts", "flv", "webm", "m4v"] }],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle("dialog:pick-directory", async () => {
    const res = await dialog.showOpenDialog({
      title: "Seleccionar carpeta",
      properties: ["openDirectory"],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle("dialog:pick-binary", async () => {
    const res = await dialog.showOpenDialog({
      title: "Seleccionar ejecutable",
      properties: ["openFile"],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle("shell:open-external", async (_evt, url: string) => {
    if (isSafeExternalUrl(url)) {
      await shell.openExternal(url);
      return true;
    }
    return false;
  });

  ipcMain.handle("updater:get-state", () => autoUpdater?.getState());
  ipcMain.handle("updater:check", async () => autoUpdater?.checkAndAutoDownload());
  ipcMain.handle("updater:quit-and-install", () => autoUpdater?.quitAndInstall() ?? false);
}

function createMainWindow(): BrowserWindow {
  const preloadMjs = join(__dirname, "../preload/index.mjs");
  const preloadJs = join(__dirname, "../preload/index.js");
  const preloadPath = existsSync(preloadMjs) ? preloadMjs : preloadJs;
  const iconPath = resolveWindowIcon();

  const win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: "#090B10",
    title: "ClipForge Studio",
    ...(iconPath ? { icon: iconPath } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      zoomFactor: 1.0,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(join(__dirname, "../renderer/index.html"));
  }

  return win;
}

void app.whenReady().then(async () => {
  app.setAppUserModelId("com.clipforge.studio");
  autoUpdater = new GitHubAutoUpdater(() => {
    stopManagedServices();
  });
  registerIpcHandlers();
  await ensurePackagedServices();
  createMainWindow();
  autoUpdater.startAutoSchedule();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on("before-quit", () => {
  autoUpdater?.stopAutoSchedule();
  stopManagedServices();
});

app.on("window-all-closed", () => {
  stopManagedServices();
  if (process.platform !== "darwin") app.quit();
});

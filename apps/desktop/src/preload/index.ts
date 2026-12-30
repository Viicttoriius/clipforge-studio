import { contextBridge, ipcRenderer } from "electron";
import { API_DEFAULT_PORT } from "@clipforge/shared";
import type { ClipForgeDesktopBridge, UpdaterState } from "./bridge.js";

const apiPort = process.env.CLIPFORGE_API_PORT ?? String(API_DEFAULT_PORT);

const bridge: ClipForgeDesktopBridge = {
  isElectron: true,
  apiBaseUrl: `http://127.0.0.1:${apiPort}`,
  pickVideoFile: () => ipcRenderer.invoke("dialog:pick-video") as Promise<string | null>,
  pickDirectory: () => ipcRenderer.invoke("dialog:pick-directory") as Promise<string | null>,
  pickBinary: () => ipcRenderer.invoke("dialog:pick-binary") as Promise<string | null>,
  openExternal: (url: string) => ipcRenderer.invoke("shell:open-external", url) as Promise<boolean>,
  getUpdaterState: () => ipcRenderer.invoke("updater:get-state") as Promise<UpdaterState>,
  checkForUpdates: () => ipcRenderer.invoke("updater:check") as Promise<UpdaterState>,
  quitAndInstallUpdate: () => ipcRenderer.invoke("updater:quit-and-install") as Promise<boolean>,
  onUpdaterState: (listener: (state: UpdaterState) => void) => {
    const wrapped = (_evt: Electron.IpcRendererEvent, state: UpdaterState) => listener(state);
    ipcRenderer.on("updater:state", wrapped);
    return () => {
      ipcRenderer.removeListener("updater:state", wrapped);
    };
  },
};

contextBridge.exposeInMainWorld("clipforge", bridge);

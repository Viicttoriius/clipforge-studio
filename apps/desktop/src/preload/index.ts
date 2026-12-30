import { contextBridge, ipcRenderer } from "electron";
import { API_DEFAULT_PORT } from "@clipforge/shared";
import type { ClipForgeDesktopBridge } from "./bridge.js";

const apiPort = process.env.CLIPFORGE_API_PORT ?? String(API_DEFAULT_PORT);

const bridge: ClipForgeDesktopBridge = {
  isElectron: true,
  apiBaseUrl: `http://127.0.0.1:${apiPort}`,
  pickVideoFile: () => ipcRenderer.invoke("dialog:pick-video") as Promise<string | null>,
  pickDirectory: () => ipcRenderer.invoke("dialog:pick-directory") as Promise<string | null>,
  pickBinary: () => ipcRenderer.invoke("dialog:pick-binary") as Promise<string | null>,
  openExternal: (url: string) => ipcRenderer.invoke("shell:open-external", url) as Promise<boolean>,
};

contextBridge.exposeInMainWorld("clipforge", bridge);

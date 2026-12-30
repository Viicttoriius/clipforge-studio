export type UpdaterStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "downloading"
  | "downloaded"
  | "installing"
  | "error";

export interface UpdaterState {
  status: UpdaterStatus;
  currentVersion: string;
  latestVersion: string | null;
  progressPct: number;
  downloadedMb: number;
  totalMb: number;
  releaseNotes: string | null;
  releaseUrl: string | null;
  checkedAt: string | null;
  error: string | null;
}

export interface ClipForgeDesktopBridge {
  readonly isElectron: boolean;
  readonly apiBaseUrl: string;
  pickVideoFile(): Promise<string | null>;
  pickDirectory(): Promise<string | null>;
  pickBinary(): Promise<string | null>;
  openExternal(url: string): Promise<boolean>;
  getUpdaterState(): Promise<UpdaterState>;
  checkForUpdates(): Promise<UpdaterState>;
  quitAndInstallUpdate(): Promise<boolean>;
  onUpdaterState(listener: (state: UpdaterState) => void): () => void;
}

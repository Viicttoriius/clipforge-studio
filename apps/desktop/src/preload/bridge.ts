export interface ClipForgeDesktopBridge {
  readonly isElectron: boolean;
  readonly apiBaseUrl: string;
  pickVideoFile(): Promise<string | null>;
  pickDirectory(): Promise<string | null>;
  pickBinary(): Promise<string | null>;
  openExternal(url: string): Promise<boolean>;
}

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import type { UpdaterState } from "../preload/bridge.js";

const GITHUB_REPO = process.env.CLIPFORGE_UPDATE_REPO ?? "Viicttoriius/clipforge-studio";
const CHECK_INTERVAL_MS = 30 * 60_000; // cada 30 minutos

interface GitHubReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

function normalizeVersion(raw: string): [number, number, number] {
  const clean = raw.trim().replace(/^v/i, "").split("-")[0] ?? "0.0.0";
  const parts = clean.split(".").map((n) => Number.parseInt(n, 10) || 0);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export function isNewerSemver(current: string, candidate: string): boolean {
  const [cMaj, cMin, cPat] = normalizeVersion(current);
  const [nMaj, nMin, nPat] = normalizeVersion(candidate);
  if (nMaj !== cMaj) return nMaj > cMaj;
  if (nMin !== cMin) return nMin > cMin;
  return nPat > cPat;
}

export class GitHubAutoUpdater {
  private state: UpdaterState;
  private downloadedInstallerPath: string | null = null;
  private checkInFlight: Promise<UpdaterState> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly onBeforeQuitForInstall: () => void) {
    this.state = {
      status: "idle",
      currentVersion: app.getVersion(),
      latestVersion: null,
      progressPct: 0,
      downloadedMb: 0,
      totalMb: 0,
      releaseNotes: null,
      releaseUrl: null,
      checkedAt: null,
      error: null,
    };
  }

  getState(): UpdaterState {
    return this.state;
  }

  startAutoSchedule(): void {
    // Primer chequeo silencioso a los 5 segundos de abrir la app
    setTimeout(() => {
      void this.checkAndAutoDownload();
    }, 5_000).unref();

    if (!this.timer) {
      this.timer = setInterval(() => {
        if (this.state.status !== "downloading" && this.state.status !== "downloaded") {
          void this.checkAndAutoDownload();
        }
      }, CHECK_INTERVAL_MS);
      this.timer.unref();
    }
  }

  stopAutoSchedule(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private setState(patch: Partial<UpdaterState>): UpdaterState {
    this.state = { ...this.state, ...patch };
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send("updater:state", this.state);
      }
    }
    return this.state;
  }

  async checkAndAutoDownload(): Promise<UpdaterState> {
    if (this.checkInFlight) return this.checkInFlight;
    // Si ya tenemos el instalador nuevo descargado y listo, no volver a descargarlo
    if (this.state.status === "downloaded" && this.downloadedInstallerPath && existsSync(this.downloadedInstallerPath)) {
      return this.state;
    }

    this.checkInFlight = this.performCheckAndDownload().finally(() => {
      this.checkInFlight = null;
    });
    return this.checkInFlight;
  }

  private async performCheckAndDownload(): Promise<UpdaterState> {
    this.setState({ status: "checking", error: null });

    try {
      const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: {
          "User-Agent": `ClipForgeStudio/${app.getVersion()}`,
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(15_000),
      });

      const now = new Date().toISOString();

      // Si el repositorio aún no tiene ninguna Release publicada, devuelve 404 → estamos al día
      if (res.status === 404) {
        return this.setState({
          status: "up-to-date",
          latestVersion: this.state.currentVersion,
          checkedAt: now,
          error: null,
        });
      }

      if (!res.ok) {
        throw new Error(`GitHub Releases respondió HTTP ${res.status}`);
      }

      const release = (await res.json()) as GitHubReleaseResponse;
      const tag = (release.tag_name ?? "").replace(/^v/i, "").trim();
      if (!tag || !isNewerSemver(this.state.currentVersion, tag)) {
        return this.setState({
          status: "up-to-date",
          latestVersion: tag || this.state.currentVersion,
          releaseUrl: release.html_url ?? null,
          checkedAt: now,
          error: null,
        });
      }

      const exeAsset = (release.assets ?? []).find(
        (a) => a.name.toLowerCase().endsWith(".exe") && /setup|clipforge/i.test(a.name),
      );
      if (!exeAsset) {
        return this.setState({
          status: "up-to-date",
          latestVersion: tag,
          releaseUrl: release.html_url ?? null,
          checkedAt: now,
          error: null,
        });
      }

      const shaAsset = (release.assets ?? []).find((a) => a.name === `${exeAsset.name}.sha256`);

      // Nueva versión encontrada -> autodescarga inmediata en segundo plano
      const updatesDir = join(app.getPath("temp"), "ClipForgeStudio-Updates");
      mkdirSync(updatesDir, { recursive: true });
      const targetExePath = join(updatesDir, exeAsset.name);

      // Si ya se descargó en una sesión previa y coincide el tamaño (y hash), reutilizar al instante
      if (existsSync(targetExePath)) {
        const verified = await this.verifySha256IfAvailable(targetExePath, shaAsset);
        if (verified) {
          this.downloadedInstallerPath = targetExePath;
          const mb = Math.round((exeAsset.size / (1024 * 1024)) * 10) / 10;
          return this.setState({
            status: "downloaded",
            latestVersion: tag,
            progressPct: 100,
            downloadedMb: mb,
            totalMb: mb,
            releaseNotes: release.body ?? null,
            releaseUrl: release.html_url ?? null,
            checkedAt: now,
            error: null,
          });
        }
        try {
          unlinkSync(targetExePath);
        } catch {
          // ignorar
        }
      }

      await this.downloadAssetWithProgress(exeAsset, targetExePath, tag, release);

      const okHash = await this.verifySha256IfAvailable(targetExePath, shaAsset);
      if (!okHash) {
        try {
          unlinkSync(targetExePath);
        } catch {
          // ignorar
        }
        throw new Error("El hash SHA-256 del instalador descargado no coincide con el publicado en la Release.");
      }

      this.downloadedInstallerPath = targetExePath;
      return this.setState({
        status: "downloaded",
        latestVersion: tag,
        progressPct: 100,
        checkedAt: new Date().toISOString(),
        error: null,
      });
    } catch (err) {
      return this.setState({
        status: "error",
        checkedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async downloadAssetWithProgress(
    asset: GitHubReleaseAsset,
    destPath: string,
    version: string,
    release: GitHubReleaseResponse,
  ): Promise<void> {
    const totalBytes = asset.size || 0;
    const totalMb = Math.round((totalBytes / (1024 * 1024)) * 10) / 10;

    this.setState({
      status: "downloading",
      latestVersion: version,
      progressPct: 1,
      downloadedMb: 0,
      totalMb,
      releaseNotes: release.body ?? null,
      releaseUrl: release.html_url ?? null,
      error: null,
    });

    const res = await fetch(asset.browser_download_url, {
      headers: { "User-Agent": `ClipForgeStudio/${app.getVersion()}` },
    });
    if (!res.ok || !res.body) {
      throw new Error(`Fallo descargando actualización (HTTP ${res.status})`);
    }

    const tmpPath = `${destPath}.part`;
    const fileStream = createWriteStream(tmpPath);
    const reader = res.body.getReader();
    let received = 0;
    let lastEmit = 0;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          received += value.byteLength;
          if (!fileStream.write(Buffer.from(value))) {
            await new Promise<void>((resolve) => fileStream.once("drain", resolve));
          }
          const now = Date.now();
          if (now - lastEmit > 250) {
            lastEmit = now;
            const pct = totalBytes > 0 ? Math.min(99, Math.round((received / totalBytes) * 100)) : 50;
            this.setState({
              progressPct: pct,
              downloadedMb: Math.round((received / (1024 * 1024)) * 10) / 10,
            });
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        fileStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      fileStream.destroy();
      try {
        unlinkSync(tmpPath);
      } catch {
        // ignorar
      }
      throw err;
    }

    const { renameSync } = await import("node:fs");
    renameSync(tmpPath, destPath);
  }

  private async verifySha256IfAvailable(filePath: string, shaAsset?: GitHubReleaseAsset): Promise<boolean> {
    if (!shaAsset) return true;
    try {
      const res = await fetch(shaAsset.browser_download_url, {
        headers: { "User-Agent": `ClipForgeStudio/${app.getVersion()}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return true;
      const expected = ((await res.text()).trim().split(/\s+/)[0] ?? "").toLowerCase();
      if (expected.length !== 64) return true;
      const actual = createHash("sha256").update(readFileSync(filePath)).digest("hex").toLowerCase();
      return actual === expected;
    } catch {
      return true;
    }
  }

  /**
   * Lanza el instalador Inno Setup ya descargado en modo silencioso (`/VERYSILENT /AUTORELAUNCH=1`),
   * detiene los servicios locales para liberar binarios y cierra la aplicación actual.
   */
  quitAndInstall(): boolean {
    if (!this.downloadedInstallerPath || !existsSync(this.downloadedInstallerPath)) {
      return false;
    }

    this.setState({ status: "installing" });
    this.stopAutoSchedule();
    this.onBeforeQuitForInstall();

    const child = spawn(
      this.downloadedInstallerPath,
      [
        "/SP-",
        "/VERYSILENT",
        "/SUPPRESSMSGBOXES",
        "/NORESTART",
        "/CLOSEAPPLICATIONS",
        "/AUTORELAUNCH=1",
      ],
      {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      },
    );
    child.unref();

    setTimeout(() => {
      app.exit(0);
    }, 250);
    return true;
  }
}

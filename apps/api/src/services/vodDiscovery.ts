import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import type { PlatformSource, RegisterLocalVod, Vod } from "@clipforge/shared";
import type { Repositories } from "../db/repositories/index.js";
import type { EventBus } from "../lib/events.js";
import { resolveBinary, resolveWorkerPython, runProcess } from "../lib/proc.js";

const VIDEO_EXTS = new Set([".mp4", ".mkv", ".mov", ".ts", ".flv", ".webm", ".m4v"]);

function parseTwitchDuration(raw: string): number {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(raw.trim());
  if (!m) return 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

export class VodDiscoveryService {
  private twitchToken: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly repos: Repositories,
    private readonly events?: EventBus,
  ) {}

  private async probeDurationSec(filePath: string): Promise<number | null> {
    const bin = resolveBinary(this.repos.settings.get("tools").ffprobe, ["ffprobe"]);
    if (!bin) return null;
    const res = await runProcess(
      bin,
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
      { timeoutMs: 8_000 },
    );
    if (res.exitCode !== 0) return null;
    const val = Number(res.stdout.trim());
    return Number.isFinite(val) && val >= 0 ? Math.round(val * 1000) / 1000 : null;
  }

  async registerLocalFile(input: RegisterLocalVod): Promise<Vod> {
    const fullPath = resolve(input.path);
    if (!existsSync(fullPath)) {
      throw new Error(`El archivo local no existe: ${fullPath}`);
    }
    const st = statSync(fullPath);
    if (!st.isFile()) {
      throw new Error(`La ruta indicada no es un archivo: ${fullPath}`);
    }
    const ext = extname(fullPath).toLowerCase();
    if (!VIDEO_EXTS.has(ext)) {
      throw new Error(`Formato de vídeo no soportado (${ext}). Usa: ${[...VIDEO_EXTS].join(", ")}`);
    }

    const externalId = createHash("sha256")
      .update(`${fullPath}|${st.size}`)
      .digest("hex")
      .slice(0, 24);
    const durationSec = await this.probeDurationSec(fullPath);
    const defaultTitle = basename(fullPath, ext);

    const vod = this.repos.vods.upsert({
      platform: "local",
      externalId,
      channel: input.channel ?? "local",
      title: input.title?.trim() || defaultTitle,
      game: input.game?.trim() || null,
      durationSec,
      recordedAt: st.mtime.toISOString(),
      thumbnailUrl: null,
      vodUrl: null,
      localPath: fullPath,
      status: "discovered",
    });

    // Si hay chat JSONL explícito o un archivo hermano <video>.jsonl (listener OBS/Kick), lo vinculamos
    const siblingJsonl = fullPath.slice(0, fullPath.length - ext.length) + ".jsonl";
    const chatPath = input.chatLogPath ? resolve(input.chatLogPath) : existsSync(siblingJsonl) ? siblingJsonl : null;
    if (chatPath && existsSync(chatPath)) {
      const existingAssets = this.repos.vods.listAssets(vod.id);
      if (!existingAssets.some((a) => a.kind === "chat_jsonl" && a.path === chatPath)) {
        const chatStat = statSync(chatPath);
        this.repos.vods.addAsset(vod.id, "chat_jsonl", chatPath, chatStat.size, { autoDetected: !input.chatLogPath });
      }
    }

    this.events?.broadcast({ type: "vod.upserted", vod });
    return vod;
  }

  async scanLocalFolder(folderOverride?: string, channel = "local"): Promise<{ scanned: number; registered: Vod[] }> {
    const folder = folderOverride?.trim() || this.repos.settings.get("storage").obsRecordingsDir || this.repos.settings.get("kick").obsFolder;
    if (!folder) {
      throw new Error("Configura primero la carpeta de grabaciones OBS en Ajustes o indícala al escanear.");
    }
    const dir = resolve(folder);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      throw new Error(`La carpeta no existe o no es un directorio: ${dir}`);
    }

    const entries = readdirSync(dir, { withFileTypes: true });
    const videoFiles = entries
      .filter((e) => e.isFile() && VIDEO_EXTS.has(extname(e.name).toLowerCase()))
      .map((e) => join(dir, e.name));

    const registered: Vod[] = [];
    for (const file of videoFiles) {
      const vod = await this.registerLocalFile({ path: file, channel });
      registered.push(vod);
    }
    return { scanned: videoFiles.length, registered };
  }

  async registerByUrl(rawUrl: string, gameOverride?: string | null): Promise<Vod> {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    let platform: PlatformSource;
    if (host.includes("twitch.tv")) platform = "twitch";
    else if (host.includes("kick.com")) platform = "kick";
    else throw new Error("URL no reconocida: introduce un enlace directo a un VOD de Twitch o Kick.");

    // Si yt-dlp está disponible (binario o módulo Python firmado del worker), extraemos metadatos sin descargar vídeo
    const ytDlp = resolveBinary(this.repos.settings.get("tools").ytDlp, ["yt-dlp"]);
    const workerPy = ytDlp ? null : resolveWorkerPython();
    const ytCmd = ytDlp ?? workerPy;
    const ytBaseArgs = ytDlp ? [] : ["-m", "yt_dlp"];
    if (ytCmd) {
      const res = await runProcess(
        ytCmd,
        [...ytBaseArgs, "--dump-single-json", "--no-playlist", "--skip-download", "--no-warnings", parsed.toString()],
        { timeoutMs: 15_000 },
      );
      if (res.exitCode === 0 && res.stdout.trim()) {
        try {
          const meta = JSON.parse(res.stdout.trim()) as {
            id?: string;
            title?: string;
            uploader?: string;
            channel?: string;
            duration?: number;
            thumbnail?: string;
            timestamp?: number;
          };
          const vod = this.repos.vods.upsert({
            platform,
            externalId: String(meta.id ?? parsed.pathname),
            channel: meta.uploader ?? meta.channel ?? platform,
            title: meta.title ?? `VOD ${platform}`,
            game: gameOverride ?? null,
            durationSec: typeof meta.duration === "number" ? meta.duration : null,
            recordedAt: typeof meta.timestamp === "number" ? new Date(meta.timestamp * 1000).toISOString() : new Date().toISOString(),
            thumbnailUrl: meta.thumbnail ?? null,
            vodUrl: parsed.toString(),
            localPath: null,
            status: "discovered",
          });
          this.events?.broadcast({ type: "vod.upserted", vod });
          return vod;
        } catch {
          // continúa al registro ligero por URL
        }
      }
    }

    const parts = parsed.pathname.split("/").filter(Boolean);
    const externalId = parts[parts.length - 1] ?? createHash("sha256").update(parsed.toString()).digest("hex").slice(0, 16);
    const channelGuess = parts[0] && parts[0] !== "videos" ? parts[0] : platform;

    const vod = this.repos.vods.upsert({
      platform,
      externalId,
      channel: channelGuess,
      title: `${platform === "twitch" ? "Twitch" : "Kick"} VOD #${externalId}`,
      game: gameOverride ?? null,
      durationSec: null,
      recordedAt: new Date().toISOString(),
      thumbnailUrl: null,
      vodUrl: parsed.toString(),
      localPath: null,
      status: "discovered",
    });
    this.events?.broadcast({ type: "vod.upserted", vod });
    return vod;
  }

  async syncTwitchChannel(channelOverride?: string, limit = 20): Promise<Vod[]> {
    const twitchCfg = this.repos.settings.get("twitch");
    const login = (channelOverride ?? twitchCfg.channelLogin ?? "").trim().toLowerCase();
    if (!twitchCfg.clientId || !twitchCfg.clientSecret) {
      throw new Error("Configura Client ID y Client Secret de Twitch Helix en Ajustes antes de sincronizar.");
    }
    if (!login) {
      throw new Error("Indica el nombre del canal de Twitch (channelLogin) para listar sus VODs.");
    }

    const token = await this.getTwitchAppToken(twitchCfg.clientId, twitchCfg.clientSecret);
    const headers = {
      "Client-ID": twitchCfg.clientId,
      Authorization: `Bearer ${token}`,
    };

    const userRes = await fetch(`https://api.twitch.tv/helix/users?login=${encodeURIComponent(login)}`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!userRes.ok) {
      throw new Error(`Twitch Helix /users respondió HTTP ${userRes.status}`);
    }
    const userJson = (await userRes.json()) as { data?: { id: string; display_name: string }[] };
    const user = userJson.data?.[0];
    if (!user) {
      throw new Error(`No existe ningún canal de Twitch con login "${login}"`);
    }

    const videosRes = await fetch(
      `https://api.twitch.tv/helix/videos?user_id=${encodeURIComponent(user.id)}&type=archive&first=${Math.min(100, limit)}`,
      { headers, signal: AbortSignal.timeout(12_000) },
    );
    if (!videosRes.ok) {
      throw new Error(`Twitch Helix /videos respondió HTTP ${videosRes.status}`);
    }
    const videosJson = (await videosRes.json()) as {
      data?: {
        id: string;
        title: string;
        duration: string;
        created_at: string;
        thumbnail_url: string;
        url: string;
      }[];
    };

    const upserted: Vod[] = [];
    for (const v of videosJson.data ?? []) {
      const thumb = v.thumbnail_url
        ? v.thumbnail_url.replace("%{width}", "640").replace("%{height}", "360")
        : null;
      const vod = this.repos.vods.upsert({
        platform: "twitch",
        externalId: v.id,
        channel: user.display_name,
        title: v.title,
        game: null,
        durationSec: parseTwitchDuration(v.duration),
        recordedAt: new Date(v.created_at).toISOString(),
        thumbnailUrl: thumb,
        vodUrl: v.url,
        localPath: null,
        status: "discovered",
      });
      this.events?.broadcast({ type: "vod.upserted", vod });
      upserted.push(vod);
    }
    return upserted;
  }

  /**
   * Conector dual para Kick:
   * 1) Intenta listar VODs recientes mediante la API pública v2 de Kick (`kick.com/api/v2/channels/<slug>/videos`)
   * 2) Si Cloudflare bloquea la llamada directa, usa `yt-dlp --flat-playlist` sobre `https://kick.com/<slug>/videos`
   * 3) Si tampoco hay VODs públicos y existe carpeta OBS de fallback configurada en `kick.obsFolder`, la escanea.
   */
  async syncKickChannel(slugOverride?: string, limit = 15): Promise<Vod[]> {
    const kickCfg = this.repos.settings.get("kick");
    const slug = (slugOverride ?? kickCfg.channelSlug ?? "").trim().replace(/^@/, "").toLowerCase();
    if (!slug) {
      throw new Error("Indica el nombre del canal de Kick para sincronizar sus directos.");
    }

    const upserted: Vod[] = [];

    // Intento 1: Kick API v2
    try {
      const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}/videos`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const items = (await res.json()) as {
          uuid?: string;
          id?: number | string;
          session_title?: string;
          duration?: number;
          created_at?: string;
          thumbnail?: { src?: string } | string;
          categories?: { name?: string }[];
        }[];
        for (const item of (Array.isArray(items) ? items : []).slice(0, limit)) {
          const extId = String(item.uuid ?? item.id ?? "");
          if (!extId) continue;
          const thumb =
            typeof item.thumbnail === "string" ? item.thumbnail : (item.thumbnail?.src ?? null);
          // Kick reporta duration en milisegundos en varios endpoints v2
          const rawDur = typeof item.duration === "number" ? item.duration : null;
          const durSec = rawDur !== null ? (rawDur > 86_400 ? Math.round(rawDur / 1000) : rawDur) : null;
          const vod = this.repos.vods.upsert({
            platform: "kick",
            externalId: extId,
            channel: slug,
            title: item.session_title ?? `Directo de ${slug}`,
            game: item.categories?.[0]?.name ?? null,
            durationSec: durSec,
            recordedAt: item.created_at ? new Date(item.created_at).toISOString() : new Date().toISOString(),
            thumbnailUrl: thumb,
            vodUrl: `https://kick.com/${slug}/videos/${extId}`,
            localPath: null,
            status: "discovered",
          });
          this.events?.broadcast({ type: "vod.upserted", vod });
          upserted.push(vod);
        }
        if (upserted.length > 0) return upserted;
      }
    } catch {
      // cae a yt-dlp / carpeta OBS
    }

    // Intento 2: yt-dlp flat-playlist
    const ytDlp = resolveBinary(this.repos.settings.get("tools").ytDlp, ["yt-dlp"]);
    const workerPy = ytDlp ? null : resolveWorkerPython();
    const ytCmd = ytDlp ?? workerPy;
    const ytBaseArgs = ytDlp ? [] : ["-m", "yt_dlp"];
    if (ytCmd) {
      const r = await runProcess(
        ytCmd,
        [
          ...ytBaseArgs,
          "--flat-playlist",
          "--dump-single-json",
          "--playlist-end",
          String(limit),
          "--no-warnings",
          `https://kick.com/${slug}/videos`,
        ],
        { timeoutMs: 20_000 },
      );
      if (r.exitCode === 0 && r.stdout.trim()) {
        try {
          const parsed = JSON.parse(r.stdout.trim()) as {
            entries?: { id?: string; title?: string; url?: string; duration?: number; thumbnails?: { url?: string }[] }[];
          };
          for (const e of parsed.entries ?? []) {
            if (!e.id && !e.url) continue;
            const extId = String(e.id ?? e.url);
            const vod = this.repos.vods.upsert({
              platform: "kick",
              externalId: extId,
              channel: slug,
              title: e.title ?? `Directo Kick ${slug}`,
              game: null,
              durationSec: typeof e.duration === "number" ? e.duration : null,
              recordedAt: new Date().toISOString(),
              thumbnailUrl: e.thumbnails?.[0]?.url ?? null,
              vodUrl: e.url?.startsWith("http") ? e.url : `https://kick.com/${slug}/videos/${extId}`,
              localPath: null,
              status: "discovered",
            });
            this.events?.broadcast({ type: "vod.upserted", vod });
            upserted.push(vod);
          }
          if (upserted.length > 0) return upserted;
        } catch {
          // continúa al fallback OBS
        }
      }
    }

    // Intento 3: Fallback a carpeta OBS de Kick si está configurada
    if (kickCfg.obsFolder && existsSync(kickCfg.obsFolder)) {
      const scanned = await this.scanLocalFolder(kickCfg.obsFolder, slug);
      return scanned.registered;
    }

    throw new Error(
      `No se encontraron VODs públicos en Kick para "${slug}" (o Cloudflare bloqueó el listado). Puedes pegar el enlace directo de un VOD de Kick o configurar tu carpeta OBS de respaldo.`,
    );
  }

  private async getTwitchAppToken(clientId: string, clientSecret: string): Promise<string> {
    if (this.twitchToken && this.twitchToken.expiresAt > Date.now() + 60_000) {
      return this.twitchToken.token;
    }
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "client_credentials",
    });
    const res = await fetch("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Error autenticando con Twitch OAuth (HTTP ${res.status}). Revisa Client ID / Secret.`);
    }
    const data = (await res.json()) as { access_token: string; expires_in: number };
    this.twitchToken = {
      token: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    };
    return data.access_token;
  }
}

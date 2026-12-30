import { existsSync, openSync, closeSync, readSync, readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import type { PublishMetadata } from "@clipforge/shared";
import type { StoredOAuthClientConfig, StoredOAuthTokens } from "../../db/repositories/connections.js";
import type { PublishProviderAdapter, PublishUploadContext, PublishUploadResult } from "./types.js";

const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];

// Tamaño de bloque múltiplo de 256 KB requerido por Google Resumable Upload API (8 MB)
const CHUNK_SIZE = 8 * 1024 * 1024;

function formatYoutubeTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function buildYoutubeDescription(meta: PublishMetadata, isShort: boolean): string {
  const parts: string[] = [];
  if (meta.description.trim()) {
    parts.push(meta.description.trim());
  }
  if (meta.chapters.length > 0 && !isShort) {
    const sorted = [...meta.chapters].sort((a, b) => a.atSec - b.atSec);
    if (sorted[0]?.atSec !== 0) {
      sorted.unshift({ atSec: 0, title: "Intro" });
    }
    const chapterBlock = sorted.map((c) => `${formatYoutubeTimestamp(c.atSec)} ${c.title}`).join("\n");
    parts.push(`Capítulos:\n${chapterBlock}`);
  }
  if (isShort && !/#shorts\b/i.test(parts.join(" "))) {
    parts.push("#Shorts");
  }
  return parts.join("\n\n").slice(0, 5000);
}

/**
 * Adaptador oficial para YouTube Data API v3:
 * - OAuth 2.0 + PKCE S256 con loopback local y renovación automática de `refresh_token`
 * - Protocolo Resumable Upload por bloques de 8 MB desde disco (sin cargar MP4 grandes en RAM)
 * - Soporte de `private`, `unlisted` y `scheduled` (`privacyStatus="private"` + `publishAt`)
 * - Subida de miniatura personalizada (`thumbnails.set`)
 */
export class YouTubePublishAdapter implements PublishProviderAdapter {
  readonly platform = "youtube" as const;
  readonly supportedTargets = ["youtube", "youtube_shorts"] as const;
  readonly supportsNativeScheduledUpload = true;

  buildAuthorizeUrl(params: {
    client: StoredOAuthClientConfig;
    redirectUri: string;
    state: string;
    codeChallenge: string;
  }): string {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", params.client.clientId);
    url.searchParams.set("redirect_uri", params.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", YOUTUBE_SCOPES.join(" "));
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("state", params.state);
    url.searchParams.set("code_challenge", params.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  async exchangeCode(params: {
    client: StoredOAuthClientConfig;
    code: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<{ tokens: StoredOAuthTokens; accountName: string; scopes: string[] }> {
    const body = new URLSearchParams({
      client_id: params.client.clientId,
      code: params.code,
      code_verifier: params.codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: params.redirectUri,
    });
    if (params.client.clientSecret) {
      body.set("client_secret", params.client.clientSecret);
    }

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Google OAuth token exchange falló (HTTP ${res.status}): ${text.slice(0, 300)}`);
    }
    const data = JSON.parse(text) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    const accountName = await this.fetchChannelTitle(data.access_token);
    return {
      tokens: {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? null,
        expiresAtEpochMs: data.expires_in ? Date.now() + data.expires_in * 1000 : null,
      },
      accountName,
      scopes: data.scope ? data.scope.split(" ") : YOUTUBE_SCOPES,
    };
  }

  private async fetchChannelTitle(accessToken: string): Promise<string> {
    try {
      const res = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return "Canal de YouTube";
      const json = (await res.json()) as { items?: { snippet?: { title?: string } }[] };
      return json.items?.[0]?.snippet?.title ?? "Canal de YouTube";
    } catch {
      return "Canal de YouTube";
    }
  }

  private async ensureFreshAccessToken(ctx: PublishUploadContext): Promise<string> {
    const expires = ctx.tokens.expiresAtEpochMs;
    if (!expires || expires > Date.now() + 90_000) {
      return ctx.tokens.accessToken;
    }
    if (!ctx.tokens.refreshToken) {
      throw new Error("El token de YouTube expiró y no hay refresh_token disponible. Reconecta la cuenta en Scheduler.");
    }

    const body = new URLSearchParams({
      client_id: ctx.client.clientId,
      refresh_token: ctx.tokens.refreshToken,
      grant_type: "refresh_token",
    });
    if (ctx.client.clientSecret) {
      body.set("client_secret", ctx.client.clientSecret);
    }

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`Fallo renovando token de YouTube (HTTP ${res.status}). Reconecta la cuenta.`);
    }
    const refreshed = (await res.json()) as { access_token: string; expires_in?: number };
    const nextExp = refreshed.expires_in ? Date.now() + refreshed.expires_in * 1000 : null;
    ctx.onTokenRefreshed(refreshed.access_token, nextExp);
    return refreshed.access_token;
  }

  async upload(ctx: PublishUploadContext): Promise<PublishUploadResult> {
    const { job, videoPath } = ctx;
    if (!job.approvedAt) {
      throw new Error("Seguridad ClipForge: prohibido subir un vídeo sin aprobación humana previa (approvedAt=null).");
    }
    if (job.privacy === "public") {
      throw new Error("Seguridad ClipForge: solo se permiten subidas en modo private, unlisted o scheduled.");
    }
    if (!existsSync(videoPath)) {
      throw new Error(`Archivo de vídeo no encontrado para subir: ${videoPath}`);
    }

    const accessToken = await this.ensureFreshAccessToken(ctx);
    const totalBytes = statSync(videoPath).size;
    const isShort = job.target === "youtube_shorts";

    const privacyStatus = job.privacy === "unlisted" ? "unlisted" : "private";
    const statusPayload: Record<string, unknown> = {
      privacyStatus,
      selfDeclaredMadeForKids: job.metadata.madeForKids,
    };
    if (job.privacy === "scheduled" && job.scheduledAt) {
      statusPayload.publishAt = job.scheduledAt;
    }

    const videoResource = {
      snippet: {
        title: job.metadata.title.slice(0, 100),
        description: buildYoutubeDescription(job.metadata, isShort),
        tags: job.metadata.tags,
        categoryId: job.metadata.categoryId || "20",
      },
      status: statusPayload,
    };

    // 1) Iniciar sesión Resumable Upload
    ctx.onProgress(0.05, "Iniciando sesión de subida resumible en YouTube Data API v3...");
    const initRes = await fetch(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(totalBytes),
          "X-Upload-Content-Type": "video/mp4",
        },
        body: JSON.stringify(videoResource),
        signal: AbortSignal.timeout(30_000),
      },
    );

    if (!initRes.ok) {
      const errTxt = await initRes.text();
      throw new Error(`YouTube videos.insert init falló (HTTP ${initRes.status}): ${errTxt.slice(0, 400)}`);
    }

    const uploadLocation = initRes.headers.get("location");
    if (!uploadLocation) {
      throw new Error("YouTube no devolvió cabecera Location para la subida resumible.");
    }

    // 2) Enviar bloques de 8 MB leyendo directamente del descriptor de archivo
    const fd = openSync(videoPath, "r");
    let videoId: string | null = null;
    try {
      let offset = 0;
      while (offset < totalBytes) {
        const len = Math.min(CHUNK_SIZE, totalBytes - offset);
        const buf = Buffer.allocUnsafe(len);
        const bytesRead = readSync(fd, buf, 0, len, offset);
        const slice = bytesRead === len ? buf : buf.subarray(0, bytesRead);
        const endByte = offset + slice.byteLength - 1;

        const putRes = await fetch(uploadLocation, {
          method: "PUT",
          headers: {
            "Content-Length": String(slice.byteLength),
            "Content-Range": `bytes ${offset}-${endByte}/${totalBytes}`,
            "Content-Type": "video/mp4",
          },
          body: new Uint8Array(slice),
          signal: AbortSignal.timeout(5 * 60_000),
        });

        // 308 Resume Incomplete es el código esperado en bloques intermedios
        if (putRes.status === 308) {
          offset = endByte + 1;
          const pct = Math.min(0.92, 0.08 + (offset / totalBytes) * 0.84);
          ctx.onProgress(pct, `Subiendo a YouTube: ${Math.round((offset / totalBytes) * 100)}%`);
          continue;
        }

        if (putRes.ok) {
          const uploaded = (await putRes.json()) as { id?: string };
          videoId = uploaded.id ?? null;
          break;
        }

        const errTxt = await putRes.text();
        throw new Error(`Fallo en bloque ${offset}-${endByte} de YouTube (HTTP ${putRes.status}): ${errTxt.slice(0, 300)}`);
      }
    } finally {
      closeSync(fd);
    }

    if (!videoId) {
      throw new Error("La subida terminó sin recibir el videoId de YouTube.");
    }

    // 3) Subir miniatura personalizada si existe (ej. fotograma ganador del Capítulo Largo)
    const thumbPath = job.metadata.thumbnailPath;
    if (thumbPath && existsSync(thumbPath) && !isShort) {
      ctx.onProgress(0.95, "Subiendo miniatura personalizada seleccionada...");
      const ext = extname(thumbPath).toLowerCase();
      const mime = ext === ".png" ? "image/png" : "image/jpeg";
      const imgBytes = readFileSync(thumbPath);
      await fetch(
        `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": mime,
            "Content-Length": String(imgBytes.byteLength),
          },
          body: new Uint8Array(imgBytes),
          signal: AbortSignal.timeout(60_000),
        },
      ).catch(() => undefined); // Las cuentas sin teléfono verificado en YT no aceptan custom thumbnails; no abortar el vídeo ya subido
    }

    ctx.onProgress(1, "Vídeo subido correctamente a YouTube.");
    const externalUrl = isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://youtu.be/${videoId}`;
    return {
      externalId: videoId,
      externalUrl,
      nativeScheduled: job.privacy === "scheduled",
    };
  }
}

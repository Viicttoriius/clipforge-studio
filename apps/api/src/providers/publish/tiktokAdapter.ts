import { existsSync, readFileSync, statSync } from "node:fs";
import type { StoredOAuthClientConfig, StoredOAuthTokens } from "../../db/repositories/connections.js";
import type { PublishProviderAdapter, PublishUploadContext, PublishUploadResult } from "./types.js";

const TIKTOK_SCOPES = ["user.info.basic", "video.upload", "video.publish"];

/**
 * Conector para TikTok Content Posting API v2:
 * - OAuth 2.0 + PKCE (`https://www.tiktok.com/v2/auth/authorize/`)
 * - Respeta estrictamente la privacidad: usa `SELF_ONLY` (privado) o envío como borrador a la bandeja (`inbox/video/init`).
 */
export class TikTokPublishAdapter implements PublishProviderAdapter {
  readonly platform = "tiktok" as const;
  readonly supportedTargets = ["tiktok"] as const;
  readonly supportsNativeScheduledUpload = false;

  buildAuthorizeUrl(params: {
    client: StoredOAuthClientConfig;
    redirectUri: string;
    state: string;
    codeChallenge: string;
  }): string {
    const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
    url.searchParams.set("client_key", params.client.clientId);
    url.searchParams.set("scope", TIKTOK_SCOPES.join(","));
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", params.redirectUri);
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
      client_key: params.client.clientId,
      client_secret: params.client.clientSecret ?? "",
      code: params.code,
      grant_type: "authorization_code",
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    });

    const res = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`TikTok OAuth falló (HTTP ${res.status}): ${text.slice(0, 300)}`);
    }
    const data = JSON.parse(text) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      open_id?: string;
      scope?: string;
    };

    return {
      tokens: {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? null,
        expiresAtEpochMs: data.expires_in ? Date.now() + data.expires_in * 1000 : null,
        extra: { openId: data.open_id ?? null },
      },
      accountName: data.open_id ? `TikTok (${data.open_id.slice(0, 10)})` : "Cuenta TikTok",
      scopes: data.scope ? data.scope.split(",") : TIKTOK_SCOPES,
    };
  }

  async upload(ctx: PublishUploadContext): Promise<PublishUploadResult> {
    if (!ctx.job.approvedAt) {
      throw new Error("Seguridad ClipForge: prohibido subir a TikTok sin aprobación previa.");
    }
    if (!existsSync(ctx.videoPath)) {
      throw new Error(`Vídeo no encontrado: ${ctx.videoPath}`);
    }

    const size = statSync(ctx.videoPath).size;
    const caption = [
      ctx.job.metadata.title,
      ...ctx.job.metadata.tags.map((t) => (t.startsWith("#") ? t : `#${t}`)),
    ]
      .join(" ")
      .slice(0, 2200);

    ctx.onProgress(0.1, "Inicializando subida privada SELF_ONLY en TikTok Content Posting API v2...");
    const initRes = await fetch("https://open.tiktokapis.com/v2/post/publish/video/init/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ctx.tokens.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify({
        post_info: {
          title: caption,
          privacy_level: "SELF_ONLY",
          disable_duet: false,
          disable_comment: false,
          disable_stitch: false,
        },
        source_info: {
          source: "FILE_UPLOAD",
          video_size: size,
          chunk_size: size,
          total_chunk_count: 1,
        },
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!initRes.ok) {
      throw new Error(`TikTok publish init falló (HTTP ${initRes.status}): ${(await initRes.text()).slice(0, 300)}`);
    }
    const initJson = (await initRes.json()) as {
      data?: { publish_id?: string; upload_url?: string };
    };
    const uploadUrl = initJson.data?.upload_url;
    const publishId = initJson.data?.publish_id;
    if (!uploadUrl || !publishId) {
      throw new Error("TikTok no devolvió upload_url / publish_id.");
    }

    ctx.onProgress(0.45, "Transfiriendo MP4 vertical a TikTok...");
    const bytes = readFileSync(ctx.videoPath);
    const putRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(size),
        "Content-Range": `bytes 0-${size - 1}/${size}`,
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!putRes.ok) {
      throw new Error(`TikTok PUT video falló (HTTP ${putRes.status})`);
    }

    ctx.onProgress(1, "Subido a TikTok en modo SELF_ONLY (revisable en tu perfil).");
    return {
      externalId: publishId,
      externalUrl: "https://www.tiktok.com/tiktokstudio/content",
      nativeScheduled: false,
    };
  }
}

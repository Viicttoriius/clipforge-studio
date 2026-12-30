import { existsSync, readFileSync, statSync } from "node:fs";
import type { StoredOAuthClientConfig, StoredOAuthTokens } from "../../db/repositories/connections.js";
import type { PublishProviderAdapter, PublishUploadContext, PublishUploadResult } from "./types.js";

const IG_SCOPES = ["instagram_basic", "instagram_content_publish", "pages_show_list", "pages_read_engagement"];

/**
 * Conector para Instagram Graph API (Reels Resumable Upload v21.0).
 */
export class InstagramPublishAdapter implements PublishProviderAdapter {
  readonly platform = "instagram" as const;
  readonly supportedTargets = ["instagram_reels"] as const;
  readonly supportsNativeScheduledUpload = false;

  buildAuthorizeUrl(params: {
    client: StoredOAuthClientConfig;
    redirectUri: string;
    state: string;
  }): string {
    const url = new URL("https://www.facebook.com/v21.0/dialog/oauth");
    url.searchParams.set("client_id", params.client.clientId);
    url.searchParams.set("redirect_uri", params.redirectUri);
    url.searchParams.set("state", params.state);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", IG_SCOPES.join(","));
    return url.toString();
  }

  async exchangeCode(params: {
    client: StoredOAuthClientConfig;
    code: string;
    redirectUri: string;
  }): Promise<{ tokens: StoredOAuthTokens; accountName: string; scopes: string[] }> {
    const tokenUrl = new URL("https://graph.facebook.com/v21.0/oauth/access_token");
    tokenUrl.searchParams.set("client_id", params.client.clientId);
    tokenUrl.searchParams.set("client_secret", params.client.clientSecret ?? "");
    tokenUrl.searchParams.set("redirect_uri", params.redirectUri);
    tokenUrl.searchParams.set("code", params.code);

    const res = await fetch(tokenUrl, { signal: AbortSignal.timeout(15_000) });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Instagram/Meta OAuth falló (HTTP ${res.status}): ${text.slice(0, 300)}`);
    }
    const data = JSON.parse(text) as { access_token: string; expires_in?: number };

    // Resolver ig_user_id vinculado a la página de Facebook del creador
    const pagesRes = await fetch(
      `https://graph.facebook.com/v21.0/me/accounts?fields=name,instagram_business_account{id,username}&access_token=${encodeURIComponent(data.access_token)}`,
      { signal: AbortSignal.timeout(10_000) },
    );
    let igUserId: string | null = null;
    let igUsername = "Instagram Creator";
    if (pagesRes.ok) {
      const pJson = (await pagesRes.json()) as {
        data?: { instagram_business_account?: { id: string; username?: string } }[];
      };
      const acct = pJson.data?.find((p) => p.instagram_business_account)?.instagram_business_account;
      if (acct) {
        igUserId = acct.id;
        igUsername = acct.username ? `@${acct.username}` : `IG (${acct.id})`;
      }
    }

    return {
      tokens: {
        accessToken: data.access_token,
        refreshToken: null,
        expiresAtEpochMs: data.expires_in ? Date.now() + data.expires_in * 1000 : null,
        extra: { igUserId },
      },
      accountName: igUsername,
      scopes: IG_SCOPES,
    };
  }

  async upload(ctx: PublishUploadContext): Promise<PublishUploadResult> {
    if (!ctx.job.approvedAt) {
      throw new Error("Seguridad ClipForge: prohibido subir Reel sin aprobación previa.");
    }
    const igUserId = ctx.tokens.extra?.igUserId as string | undefined;
    if (!igUserId) {
      throw new Error("La cuenta conectada no tiene un Instagram Professional/Creator Account vinculado.");
    }
    if (!existsSync(ctx.videoPath)) {
      throw new Error(`Vídeo no encontrado: ${ctx.videoPath}`);
    }

    const caption = [
      ctx.job.metadata.title,
      ctx.job.metadata.description,
      ctx.job.metadata.tags.map((t) => (t.startsWith("#") ? t : `#${t}`)).join(" "),
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 2200);

    // 1) Crear contenedor Resumable Reel
    ctx.onProgress(0.1, "Creando contenedor REELS resumable en Instagram Graph API...");
    const initRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`, {
      method: "POST",
      headers: {
        Authorization: `OAuth ${ctx.tokens.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        media_type: "REELS",
        upload_type: "resumable",
        caption,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!initRes.ok) {
      throw new Error(`IG media init falló (HTTP ${initRes.status}): ${(await initRes.text()).slice(0, 300)}`);
    }
    const { id: containerId, uri: ruploadUri } = (await initRes.json()) as { id: string; uri: string };

    // 2) Subir binario MP4 a rupload.facebook.com
    ctx.onProgress(0.45, "Subiendo binario MP4 a rupload.facebook.com...");
    const size = statSync(ctx.videoPath).size;
    const bytes = readFileSync(ctx.videoPath);
    const upRes = await fetch(ruploadUri, {
      method: "POST",
      headers: {
        Authorization: `OAuth ${ctx.tokens.accessToken}`,
        offset: "0",
        file_size: String(size),
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!upRes.ok) {
      throw new Error(`IG rupload falló (HTTP ${upRes.status})`);
    }

    // 3) Si el modo elegido es "private", conservamos el contenedor listo sin llamar a media_publish público;
    //    si es "scheduled" y llegó su hora, publicamos el contenedor una vez FINISHED.
    if (ctx.job.privacy === "private") {
      ctx.onProgress(1, "Contenedor Reel subido sin publicación pública automática (modo private).");
      return {
        externalId: containerId,
        externalUrl: "https://business.facebook.com/latest/content_calendar",
        nativeScheduled: false,
      };
    }

    ctx.onProgress(0.85, "Publicando contenedor Reel programado...");
    const pubRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`, {
      method: "POST",
      headers: {
        Authorization: `OAuth ${ctx.tokens.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ creation_id: containerId }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!pubRes.ok) {
      throw new Error(`IG media_publish falló (HTTP ${pubRes.status}): ${(await pubRes.text()).slice(0, 300)}`);
    }
    const { id: mediaId } = (await pubRes.json()) as { id: string };
    return {
      externalId: mediaId,
      externalUrl: "https://www.instagram.com/",
      nativeScheduled: false,
    };
  }
}

import {
  PlatformConnectionPublicSchema,
  type PlatformConnectionPublic,
  type PlatformConnectionStatus,
  type PublishPlatformId,
} from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import type { SecretVault } from "../../lib/secretVault.js";
import { nowIso, parseJson, toJson } from "./util.js";

export interface StoredOAuthClientConfig {
  clientId: string;
  clientSecret: string | null;
}

export interface StoredOAuthTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAtEpochMs: number | null;
  extra?: Record<string, unknown>;
}

interface ConnectionRow {
  platform: string;
  account_name: string | null;
  status: string;
  scopes_json: string;
  token_ref: string | null;
  meta_json: string;
  updated_at: string;
}

const PUBLISH_PLATFORMS: readonly PublishPlatformId[] = ["youtube", "tiktok", "instagram"];

export class PlatformConnectionRepository {
  constructor(
    private readonly db: Database,
    private readonly vault: SecretVault,
  ) {}

  private clientSecretKey(platform: PublishPlatformId): string {
    return `oauth_client:${platform}`;
  }

  private tokenSecretKey(platform: PublishPlatformId): string {
    return `oauth_tokens:${platform}`;
  }

  saveClientCredentials(platform: PublishPlatformId, cfg: StoredOAuthClientConfig): void {
    this.vault.setJson(this.clientSecretKey(platform), cfg);
    const existing = this.getRow(platform);
    const nextStatus: PlatformConnectionStatus =
      existing?.status === "connected" ? "connected" : "configured";
    this.upsertRow(platform, {
      accountName: existing?.account_name ?? null,
      status: nextStatus,
      scopes: existing ? parseJson<string[]>(existing.scopes_json, []) : [],
      tokenRef: existing?.token_ref ?? null,
    });
  }

  getClientCredentials(platform: PublishPlatformId): StoredOAuthClientConfig | null {
    return this.vault.getJson<StoredOAuthClientConfig>(this.clientSecretKey(platform));
  }

  saveTokens(
    platform: PublishPlatformId,
    tokens: StoredOAuthTokens,
    accountName: string,
    scopes: readonly string[],
  ): void {
    const tokenRef = this.tokenSecretKey(platform);
    this.vault.setJson(tokenRef, tokens);
    this.upsertRow(platform, {
      accountName,
      status: "connected",
      scopes: [...scopes],
      tokenRef,
    });
  }

  getTokens(platform: PublishPlatformId): StoredOAuthTokens | null {
    return this.vault.getJson<StoredOAuthTokens>(this.tokenSecretKey(platform));
  }

  updateAccessToken(platform: PublishPlatformId, accessToken: string, expiresAtEpochMs: number | null): void {
    const curr = this.getTokens(platform);
    if (!curr) return;
    this.vault.setJson(this.tokenSecretKey(platform), {
      ...curr,
      accessToken,
      expiresAtEpochMs,
    });
  }

  disconnect(platform: PublishPlatformId, removeClientCredentials = false): void {
    this.vault.delete(this.tokenSecretKey(platform));
    if (removeClientCredentials) {
      this.vault.delete(this.clientSecretKey(platform));
    }
    const stillHasClient = this.vault.has(this.clientSecretKey(platform));
    this.upsertRow(platform, {
      accountName: null,
      status: stillHasClient ? "configured" : "disconnected",
      scopes: [],
      tokenRef: null,
    });
  }

  listPublic(apiBaseUrl: string): PlatformConnectionPublic[] {
    return PUBLISH_PLATFORMS.map((platform) => {
      const row = this.getRow(platform);
      const hasClient = this.vault.has(this.clientSecretKey(platform));
      const hasTokens = this.vault.has(this.tokenSecretKey(platform));
      const status: PlatformConnectionStatus = hasTokens
        ? ((row?.status as PlatformConnectionStatus | undefined) ?? "connected")
        : hasClient
          ? "configured"
          : "disconnected";

      return PlatformConnectionPublicSchema.parse({
        platform,
        accountName: row?.account_name ?? null,
        status,
        scopes: row ? parseJson<string[]>(row.scopes_json, []) : [],
        hasClientCredentials: hasClient,
        hasTokens,
        redirectUri: `${apiBaseUrl}/api/oauth/${platform}/callback`,
        updatedAt: row?.updated_at ?? nowIso(),
      });
    });
  }

  private getRow(platform: PublishPlatformId): ConnectionRow | undefined {
    return this.db
      .prepare("SELECT * FROM platform_connections WHERE platform = ?")
      .get(platform) as ConnectionRow | undefined;
  }

  private upsertRow(
    platform: PublishPlatformId,
    data: {
      accountName: string | null;
      status: PlatformConnectionStatus;
      scopes: string[];
      tokenRef: string | null;
    },
  ): void {
    this.db
      .prepare(
        `INSERT INTO platform_connections (platform, account_name, status, scopes_json, token_ref, meta_json, updated_at)
         VALUES (?, ?, ?, ?, ?, '{}', ?)
         ON CONFLICT(platform) DO UPDATE SET
           account_name = excluded.account_name,
           status = excluded.status,
           scopes_json = excluded.scopes_json,
           token_ref = excluded.token_ref,
           updated_at = excluded.updated_at`,
      )
      .run(platform, data.accountName, data.status, toJson(data.scopes), data.tokenRef, nowIso());
  }
}

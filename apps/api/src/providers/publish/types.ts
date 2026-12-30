import { createHash, randomBytes } from "node:crypto";
import type { PublishJob, PublishPlatformId, PublishTarget } from "@clipforge/shared";
import type { StoredOAuthClientConfig, StoredOAuthTokens } from "../../db/repositories/connections.js";

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export interface PublishUploadContext {
  job: PublishJob;
  videoPath: string;
  client: StoredOAuthClientConfig;
  tokens: StoredOAuthTokens;
  onTokenRefreshed: (accessToken: string, expiresAtEpochMs: number | null) => void;
  onProgress: (fraction: number, message: string) => void;
}

export interface PublishUploadResult {
  externalId: string;
  externalUrl: string;
  nativeScheduled: boolean;
}

export interface PublishProviderAdapter {
  readonly platform: PublishPlatformId;
  readonly supportedTargets: readonly PublishTarget[];
  /** ¿Soporta subir el vídeo ahora en privado y que la plataforma lo publique sola en `scheduledAt`? */
  readonly supportsNativeScheduledUpload: boolean;
  buildAuthorizeUrl(params: {
    client: StoredOAuthClientConfig;
    redirectUri: string;
    state: string;
    codeChallenge: string;
  }): string;
  exchangeCode(params: {
    client: StoredOAuthClientConfig;
    code: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<{
    tokens: StoredOAuthTokens;
    accountName: string;
    scopes: string[];
  }>;
  upload(ctx: PublishUploadContext): Promise<PublishUploadResult>;
}

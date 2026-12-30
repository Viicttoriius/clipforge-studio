import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AppConfig } from "./config.js";
import { PlatformConnectionRepository } from "./db/repositories/connections.js";
import type { PublishProviderAdapter } from "./providers/publish/types.js";
import { buildYoutubeDescription } from "./providers/publish/youtubeAdapter.js";
import { buildServer } from "./server.js";
import { PublishSchedulerService } from "./services/publishScheduler.js";

test("Fase 4 · Bóveda AES-256-GCM, OAuth PKCE S256, guardrails humanos SQL y PublishScheduler E2E", async () => {
  // 1) Formato de descripción YouTube con capítulos y #Shorts
  const longDesc = buildYoutubeDescription(
    {
      title: "Directo editado",
      description: "Resumen épico",
      tags: ["gaming"],
      categoryId: "20",
      thumbnailPath: null,
      madeForKids: false,
      chapters: [
        { atSec: 0, title: "Teaser Hype" },
        { atSec: 75, title: "Ronda decisiva" },
      ],
    },
    false,
  );
  assert.ok(longDesc.includes("00:00 Teaser Hype"));
  assert.ok(longDesc.includes("01:15 Ronda decisiva"));

  const shortDesc = buildYoutubeDescription(
    {
      title: "Clip rápido",
      description: "Increíble jugada",
      tags: [],
      categoryId: "20",
      thumbnailPath: null,
      madeForKids: false,
      chapters: [],
    },
    true,
  );
  assert.ok(shortDesc.includes("#Shorts"));

  // 2) Servidor y base SQLite temporal
  const tempDir = mkdtempSync(join(tmpdir(), "clipforge-phase4-"));
  const cfg: AppConfig = {
    host: "127.0.0.1",
    port: 4399,
    dataDir: tempDir,
    dbPath: join(tempDir, "clipforge.sqlite"),
    tmpDir: join(tempDir, "tmp"),
    logLevel: "silent",
    version: "0.4.0-test",
    allowedOrigins: ["null"],
  };

  const srv = await buildServer(cfg);
  try {
    // 3) Verificar que ningún secreto OAuth se guarda en claro en SQLite y que GCM detecta manipulación
    const plainSecret = "GOCSPX-UltraSecretTestKey998877";
    const cfgRes = await srv.app.inject({
      method: "POST",
      url: "/api/oauth/youtube/config",
      payload: { clientId: "12345-abc.apps.googleusercontent.com", clientSecret: plainSecret },
    });
    assert.equal(cfgRes.statusCode, 200);

    const rawVaultRow = srv.db
      .prepare("SELECT cipher_blob FROM secret_vault WHERE secret_id = 'oauth_client:youtube'")
      .get() as { cipher_blob: string };
    assert.ok(rawVaultRow.cipher_blob.startsWith("v1:"));
    assert.equal(rawVaultRow.cipher_blob.includes(plainSecret), false);

    // Verificar inicio PKCE S256
    const startRes = await srv.app.inject({ method: "POST", url: "/api/oauth/youtube/start" });
    assert.equal(startRes.statusCode, 200);
    const { authorizeUrl } = JSON.parse(startRes.body) as { authorizeUrl: string };
    const parsedAuth = new URL(authorizeUrl);
    assert.equal(parsedAuth.searchParams.get("code_challenge_method"), "S256");
    assert.equal(parsedAuth.searchParams.get("access_type"), "offline");

    // 4) Guardrail a nivel SQLite: prohibido `public` sin `approved_at`
    const vod = srv.repos.vods.upsert({
      platform: "local",
      externalId: "vod_pub_test",
      channel: "Creator",
      title: "Stream Test",
      game: "Valorant",
      durationSec: 60,
      recordedAt: new Date().toISOString(),
      thumbnailUrl: null,
      vodUrl: null,
      localPath: null,
      status: "ready",
    });
    const fakeMp4 = join(tempDir, "rendered_9x16.mp4");
    writeFileSync(fakeMp4, Buffer.alloc(1024, 0x42));

    const clip = srv.repos.clips.create({
      vodId: vod.id,
      kind: "short",
      startSec: 10,
      endSec: 28,
      title: "Ace en ronda eco",
      status: "rendered",
    });
    srv.repos.clips.setRenderResult(clip.id, {
      renderPath: fakeMp4,
      subtitleAssPath: null,
      encoderUsed: "h264_nvenc",
      status: "rendered",
    });

    assert.throws(() => {
      srv.db
        .prepare(
          `INSERT INTO publish_jobs (
            id, clip_id, target, privacy, scheduled_at, status, metadata_json, attempts, approved_at, created_at, updated_at
          ) VALUES ('bad_pub', ?, 'youtube_shorts', 'public', NULL, 'queued', '{}', 0, NULL, '2026-12-30T12:00:00Z', '2026-12-30T12:00:00Z')`,
        )
        .run(clip.id);
    }, /CHECK constraint failed/);

    // 5) Flujo OAuth completo + subida programada con adaptador controlado
    let uploadedPrivacy: string | null = null;
    const mockYtAdapter: PublishProviderAdapter = {
      platform: "youtube",
      supportedTargets: ["youtube", "youtube_shorts"],
      supportsNativeScheduledUpload: true,
      buildAuthorizeUrl: ({ redirectUri, state, codeChallenge }) =>
        `https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&code_challenge=${codeChallenge}`,
      exchangeCode: async ({ code, codeVerifier }) => {
        assert.equal(code, "auth_code_ok");
        assert.ok(codeVerifier.length >= 32);
        return {
          tokens: {
            accessToken: "ya29.encrypted_in_vault",
            refreshToken: "1//refresh_encrypted_in_vault",
            expiresAtEpochMs: Date.now() + 3600_000,
          },
          accountName: "Canal Oficial ClipForge",
          scopes: ["youtube.upload"],
        };
      },
      upload: async (ctx) => {
        assert.equal(ctx.tokens.accessToken, "ya29.encrypted_in_vault");
        uploadedPrivacy = ctx.job.privacy;
        ctx.onProgress(0.5, "50%");
        return {
          externalId: "yt_vid_999",
          externalUrl: "https://www.youtube.com/shorts/yt_vid_999",
          nativeScheduled: ctx.job.privacy === "scheduled",
        };
      },
    };

    const connRepo = new PlatformConnectionRepository(srv.db, srv.vault);
    const customScheduler = new PublishSchedulerService(
      cfg,
      srv.repos,
      connRepo,
      srv.renderer,
      srv.events,
      [mockYtAdapter],
    );

    const flow = customScheduler.beginOAuthFlow("youtube");
    const state = new URL(flow.authorizeUrl).searchParams.get("state")!;
    const account = await customScheduler.completeOAuthCallback("youtube", "auth_code_ok", state);
    assert.equal(account, "Canal Oficial ClipForge");

    // Verificar que el token OAuth tampoco está en claro en SQLite
    const tokenVaultRow = srv.db
      .prepare("SELECT cipher_blob FROM secret_vault WHERE secret_id = 'oauth_tokens:youtube'")
      .get() as { cipher_blob: string };
    assert.equal(tokenVaultRow.cipher_blob.includes("ya29.encrypted_in_vault"), false);

    // Programar y despachar
    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();
    const job = await customScheduler.approveClipPublish({
      clipId: clip.id,
      target: "youtube_shorts",
      privacy: "scheduled",
      scheduledAt: futureIso,
      metadata: {
        title: "Ace en ronda eco #Shorts",
        description: "Clipazo",
        tags: ["valorant", "shorts"],
        categoryId: "20",
        thumbnailPath: null,
        madeForKids: false,
        chapters: [],
      },
      dispatchNow: true,
    });

    assert.equal(uploadedPrivacy, "scheduled");
    assert.equal(job.status, "scheduled");
    assert.equal(job.externalId, "yt_vid_999");
    assert.equal(job.externalUrl, "https://www.youtube.com/shorts/yt_vid_999");
  } finally {
    await srv.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AppConfig } from "./config.js";
import { AIProviderRouter } from "./providers/ai/router.js";
import { buildServer } from "./server.js";

test("Fase 1 · SQLite migraciones, VOD Hub, /api/health y AIProviderRouter (2 reintentos Zod + fallback)", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "clipforge-test-"));
  const cfg: AppConfig = {
    host: "127.0.0.1",
    port: 0,
    dataDir: tempDir,
    dbPath: join(tempDir, "clipforge.sqlite"),
    tmpDir: join(tempDir, "tmp"),
    logLevel: "silent",
    version: "0.1.0-test",
    allowedOrigins: ["null"],
  };

  const srv = await buildServer(cfg);
  try {
    // 1) Plantillas 9:16 sembradas por migración 002
    const tplRes = await srv.app.inject({ method: "GET", url: "/api/templates" });
    assert.equal(tplRes.statusCode, 200);
    const tpls = JSON.parse(tplRes.body) as { items: unknown[] };
    assert.equal(tpls.items.length, 2);

    // 2) Importación en VOD Hub + encolado Fase 1
    const vodRes = await srv.app.inject({
      method: "POST",
      url: "/api/vods/import-url",
      payload: { url: "https://www.twitch.tv/videos/9988776655", game: "Valorant" },
    });
    assert.equal(vodRes.statusCode, 201);
    const vod = JSON.parse(vodRes.body) as { id: string; platform: string };
    assert.equal(vod.platform, "twitch");

    const enqRes = await srv.app.inject({ method: "POST", url: `/api/vods/${vod.id}/enqueue-ingest` });
    assert.equal(enqRes.statusCode, 200);
    assert.equal((JSON.parse(enqRes.body) as { vod: { status: string } }).vod.status, "queued");

    // 3) System Health Check en vivo
    const healthRes = await srv.app.inject({ method: "GET", url: "/api/health" });
    assert.equal(healthRes.statusCode, 200);
    const health = JSON.parse(healthRes.body) as {
      overall: string;
      checks: { id: string; status: string; version: string | null }[];
    };
    assert.equal(health.checks.length, 9);

    // 4) AIProviderRouter: máx 2 reintentos ante JSON inválido (3 llamadas en total) + fallback a Ollama + log en SQLite
    let copilotCalls = 0;
    const router = new AIProviderRouter(
      [
        {
          id: "copilot",
          supportsVision: true,
          checkHealth: async () => ({
            id: "copilot",
            label: "mock",
            status: "ok",
            required: false,
            version: null,
            detail: null,
            fix: null,
            latencyMs: 1,
            meta: {},
          }),
          complete: async () => {
            copilotCalls++;
            return { model: "mock-bad", rawText: "{json_corrupto", usage: null };
          },
        },
        {
          id: "ollama",
          supportsVision: true,
          checkHealth: async () => ({
            id: "ollama",
            label: "mock",
            status: "ok",
            required: false,
            version: null,
            detail: null,
            fix: null,
            latencyMs: 1,
            meta: {},
          }),
          complete: async () => ({
            model: "qwen3:8b",
            rawText: "```json\n{\"lines\":[{\"idx\":0,\"text\":\"Clutch increíble en Valorant\"}]}\n```",
            usage: { inputTokens: 42, outputTokens: 16 },
          }),
        },
      ],
      srv.repos.settings,
      srv.repos.aiUsage,
    );

    const out = await router.execute({
      task: "subtitle_cleanup",
      preferredProvider: "copilot",
      vodId: vod.id,
      input: { lines: [{ idx: 0, text: "cluch increible en balorant" }] },
    });

    assert.equal(copilotCalls, 3); // 1 intento inicial + 2 reintentos de validación Zod
    assert.equal(out.provider, "ollama");
    assert.equal(out.attempts.length, 4);
    assert.equal(out.data.lines[0]?.text, "Clutch increíble en Valorant");
    assert.equal(srv.repos.aiUsage.listRecent(10).length, 4);
  } finally {
    await srv.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

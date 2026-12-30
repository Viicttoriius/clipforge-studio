import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AppConfig } from "./config.js";
import { parseAgyQuotaGroups } from "./providers/ai/antigravityAdapter.js";
import { buildServer } from "./server.js";

test("Fase 5 · Cuotas reales Google Antigravity 1.6+, catálogo tienda Ollama y asistente Setup", async () => {
  // 1) Parseo exacto del sobre real de `agy usage --json` (Gemini 80% disponible aunque Claude esté en 0%)
  const agyPayload = {
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", name: "Weekly Limit", window: "weekly", remaining_fraction: 0.7 },
              { id: "gemini-5h", name: "5h Limit", window: "5h", remaining_fraction: 0.8 },
            ],
          },
          {
            name: "Claude and GPT models",
            buckets: [{ id: "3p-5h", name: "5h Limit", window: "5h", remaining_fraction: 0 }],
          },
        ],
      },
    },
  };
  const groups = parseAgyQuotaGroups(agyPayload);
  assert.equal(groups.length, 2);
  assert.equal(groups[0]?.lowestPct, 70);
  assert.equal(groups[1]?.lowestPct, 0);

  // 2) Endpoints de Setup (Antigravity status + Tienda de modelos recomendados Ollama)
  const tempDir = mkdtempSync(join(tmpdir(), "clipforge-phase5-"));
  const cfg: AppConfig = {
    host: "127.0.0.1",
    port: 0,
    dataDir: tempDir,
    dbPath: join(tempDir, "clipforge.sqlite"),
    tmpDir: join(tempDir, "tmp"),
    logLevel: "silent",
    version: "0.5.0-test",
    allowedOrigins: ["null"],
  };

  const srv = await buildServer(cfg);
  try {
    const agyRes = await srv.app.inject({ method: "GET", url: "/api/setup/antigravity/status" });
    assert.equal(agyRes.statusCode, 200);
    const agyBody = JSON.parse(agyRes.body) as { installed: boolean };
    assert.equal(typeof agyBody.installed, "boolean");

    const ollRes = await srv.app.inject({ method: "GET", url: "/api/setup/ollama/catalog" });
    assert.equal(ollRes.statusCode, 200);
    const ollBody = JSON.parse(ollRes.body) as { recommended: { id: string }[] };
    assert.ok(ollBody.recommended.length >= 4);
    assert.ok(ollBody.recommended.some((m) => m.id === "qwen3:8b"));
    assert.ok(ollBody.recommended.some((m) => m.id === "qwen2.5vl:7b"));
  } finally {
    await srv.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

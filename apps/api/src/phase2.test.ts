import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AppConfig } from "./config.js";
import { AIProviderRouter } from "./providers/ai/router.js";
import { buildServer } from "./server.js";
import { computeHypeScore } from "./services/hypeScorer.js";
import type { MediaWorkerClient } from "./services/mediaWorkerClient.js";
import { PipelineRunner } from "./services/pipelineRunner.js";

function writeDummyWav(path: string, durationSec = 2): void {
  const sampleRate = 16000;
  const numSamples = sampleRate * durationSec;
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  writeFileSync(path, buf);
}

test("Fase 2 · HypeScorer multiseñal (±45s + NMS) y PipelineRunner E2E con streaming HTTP Range 206", async () => {
  // 1) Verifica que el motor multiseñal detecta la explosión alrededor del segundo 120..135 y aplica contexto ±45s
  const rmsNorm = Array.from({ length: 240 }, (_, sec) => (sec >= 118 && sec <= 136 ? 0.95 : 0.12));
  const chatMessages = [
    ...Array.from({ length: 35 }, (_, i) => ({
      t: 20 + i * 5,
      user: `u${i}`,
      text: "tranqui",
      emotes: [],
      badges: [],
    })),
    ...Array.from({ length: 60 }, (_, i) => ({
      t: 120 + (i % 14),
      user: `fan${i}`,
      text: "KEKW QUE LOCURA CLIP IT!!!",
      emotes: ["KEKW", "PogChamp"],
      badges: [],
    })),
  ];
  const segments = [
    { startSec: 10, endSec: 25, text: "Estamos farmeando tranquilos en la línea." },
    { startSec: 121, endSec: 132, text: "¡Qué locura de clutch 1v5, no puede ser, clipeadlo!" },
  ];

  const scored = computeHypeScore({
    vodId: "vod_1",
    durationSec: 240,
    rmsNorm,
    bucketSec: 1,
    segments,
    chatMessages,
    weights: { chatVelocity: 0.35, emoteDensity: 0.15, audioRms: 0.3, keywords: 0.2 },
    minScore: 50,
    maxWindows: 5,
  });

  assert.ok(scored.windows.length >= 1);
  const top = scored.windows[0]!;
  assert.ok(top.score >= 75, `Se esperaba score >= 75 y fue ${top.score}`);
  assert.ok(top.startSec <= 132 && top.endSec >= 120);
  assert.ok(top.signals.matchedKeywords.includes("jugada"));

  // 2) PipelineRunner E2E sobre base SQLite temporal + streaming HTTP Range 206
  const tempDir = mkdtempSync(join(tmpdir(), "clipforge-phase2-"));
  const cfg: AppConfig = {
    host: "127.0.0.1",
    port: 0,
    dataDir: tempDir,
    dbPath: join(tempDir, "clipforge.sqlite"),
    tmpDir: join(tempDir, "tmp"),
    logLevel: "silent",
    version: "0.2.0-test",
    allowedOrigins: ["null"],
  };

  const srv = await buildServer(cfg);
  try {
    const dummyWav = join(tempDir, "sample.wav");
    writeDummyWav(dummyWav, 3);

    const vod = srv.repos.vods.upsert({
      platform: "twitch",
      externalId: "11223344",
      channel: "TestStreamer",
      title: "Final Valorant Ranked",
      game: "Valorant",
      durationSec: 240,
      recordedAt: new Date().toISOString(),
      thumbnailUrl: null,
      vodUrl: "https://www.twitch.tv/videos/11223344",
      localPath: null,
      status: "discovered",
    });

    const stubWorker = {
      ingestAudio: async () => ({
        vodId: vod.id,
        mode: "remote_audio_only" as const,
        wavPath: dummyWav,
        previewAudioPath: dummyWav,
        wavSizeBytes: 64044,
        durationSec: 240,
      }),
      ingestChat: async () => ({
        available: false,
        source: "none",
        chatPath: null,
        messageCount: 0,
      }),
      transcribe: async () => ({
        device: "cuda",
        computeType: "float16",
        modelSize: "small",
        language: "es",
        languageProbability: 0.99,
        durationSec: 240,
        segmentCount: 2,
        segments: [
          {
            startSec: 120,
            endSec: 132,
            text: "¡Qué locura de clutch 1v5, clipeadlo!",
            words: [
              { start: 120.0, end: 120.4, word: "¡Qué", confidence: 0.98 },
              { start: 120.4, end: 121.0, word: "locura", confidence: 0.99 },
            ],
          },
        ],
      }),
      analyzeSignals: async () => ({
        durationSec: 240,
        bucketSec: 1,
        rmsNorm,
        dbfs: rmsNorm.map((v) => -40 + v * 35),
        waveform: [0.1, 0.2, 0.95, 0.3],
        silences: [{ startSec: 40, endSec: 52, durationSec: 12 }],
      }),
    } as unknown as MediaWorkerClient;

    const mockAiRouter = new AIProviderRouter(
      [
        {
          id: "copilot",
          supportsVision: true,
          checkHealth: async () => ({
            id: "copilot",
            label: "m",
            status: "ok",
            required: false,
            version: null,
            detail: null,
            fix: null,
            latencyMs: 1,
            meta: {},
          }),
          complete: async (_prompt, req) => {
            assert.equal(req.task, "moment_detection");
            const firstWin = req.input.windows[0]!;
            // Verifica que el contexto ±45s fue calculado y enviado a la IA
            assert.equal(firstWin.contextStartSec, Math.max(0, firstWin.startSec - 45));
            assert.equal(firstWin.contextEndSec, Math.min(240, firstWin.endSec + 45));
            return {
              model: "copilot-mock",
              rawText: JSON.stringify({
                moments: [
                  {
                    windowId: firstWin.windowId,
                    isClipWorthy: true,
                    score: 94,
                    startSec: 118,
                    endSec: 138,
                    kind: "short",
                    title: "Clutch 1v5 imposible en Valorant",
                    rationale: "Pico vocal + reacción explosiva tras ganar la ronda.",
                  },
                ],
              }),
              usage: { inputTokens: 180, outputTokens: 65 },
            };
          },
        },
      ],
      srv.repos.settings,
      srv.repos.aiUsage,
    );

    const runner = new PipelineRunner(cfg, srv.repos, stubWorker, mockAiRouter, srv.events);
    runner.enqueuePhase1(vod.id);

    // Esperar a que la cola asíncrona complete el VOD
    for (let i = 0; i < 50; i++) {
      const current = srv.repos.vods.getById(vod.id)!;
      if (current.status === "awaiting_review" || current.status === "failed") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const updatedVod = srv.repos.vods.getById(vod.id)!;
    assert.equal(updatedVod.status, "awaiting_review", updatedVod.error ?? "no llegó a awaiting_review");

    // 3) Endpoint /api/vods/:id/timeline devuelve waveform, heatmap, silencios, palabras y clips IA
    const tlRes = await srv.app.inject({ method: "GET", url: `/api/vods/${vod.id}/timeline` });
    assert.equal(tlRes.statusCode, 200);
    const bundle = JSON.parse(tlRes.body) as {
      mediaKind: string;
      clips: { title: string; aiProvider: string }[];
      segments: { words: unknown[] }[];
      timeline: { silences: unknown[]; heatmap: unknown[] };
    };
    assert.equal(bundle.mediaKind, "audio");
    assert.equal(bundle.clips.length, 1);
    assert.equal(bundle.clips[0]?.title, "Clutch 1v5 imposible en Valorant");
    assert.equal(bundle.clips[0]?.aiProvider, "copilot");
    assert.equal(bundle.segments[0]?.words.length, 2);
    assert.equal(bundle.timeline.silences.length, 1);

    // 4) Endpoint /api/vods/:id/stream soporta HTTP Range (206 Partial Content)
    const rangeRes = await srv.app.inject({
      method: "GET",
      url: `/api/vods/${vod.id}/stream`,
      headers: { range: "bytes=0-31" },
    });
    assert.equal(rangeRes.statusCode, 206);
    assert.equal(rangeRes.rawPayload.byteLength, 32);
  } finally {
    await srv.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

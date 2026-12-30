import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AppConfig } from "./config.js";
import { buildServer } from "./server.js";
import type { MediaWorkerClient } from "./services/mediaWorkerClient.js";
import {
  buildKeepIntervalsFromSilences,
  mapOriginalSecToEditedSec,
  RenderAndLongformService,
} from "./services/renderService.js";

test("Fase 3 · Corte de silencios/BRB, edición de subtítulos en vivo, render 9:16 .ass y plan Longform 16:9", async () => {
  // 1) Verifica algoritmo de corte de silencios/BRB y remapeo de timestamps de capítulos
  const { intervals, savedSec } = buildKeepIntervalsFromSilences(
    300,
    [
      { startSec: 50, endSec: 80, durationSec: 30 }, // silencio/BRB de 30s -> se corta
      { startSec: 140, endSec: 143, durationSec: 3 }, // pausa corta 3s (<5s) -> se conserva
      { startSec: 200, endSec: 240, durationSec: 40 }, // silencio de 40s -> se corta
    ],
    5.0,
    0.0,
  );
  assert.equal(savedSec, 70);
  assert.equal(intervals.length, 3);

  // Con un auto-teaser de 12s al inicio y 30s cortados en [50..80], el segundo 100 original pasa a 12 + (100 - 30) = 82s
  const withTeaser = [{ startSec: 110, endSec: 122, kind: "teaser" as const }, ...intervals];
  assert.equal(mapOriginalSecToEditedSec(100, withTeaser), 82);

  // 2) Integración SQLite + endpoints Fase 3
  const tempDir = mkdtempSync(join(tmpdir(), "clipforge-phase3-"));
  const cfg: AppConfig = {
    host: "127.0.0.1",
    port: 0,
    dataDir: tempDir,
    dbPath: join(tempDir, "clipforge.sqlite"),
    tmpDir: join(tempDir, "tmp"),
    logLevel: "silent",
    version: "0.3.0-test",
    allowedOrigins: ["null"],
  };

  const srv = await buildServer(cfg);
  try {
    // Editar plantilla 9:16 existente
    const tpls = srv.repos.templates.list();
    const patchTplRes = await srv.app.inject({
      method: "PATCH",
      url: `/api/templates/${tpls[0]!.id}`,
      payload: { name: "Valorant Pro 9:16", game: "Valorant" },
    });
    assert.equal(patchTplRes.statusCode, 200);
    assert.equal((JSON.parse(patchTplRes.body) as { game: string }).game, "Valorant");

    // Preparar VOD con timeline, hype windows, segmentos y clip candidato
    const vod = srv.repos.vods.upsert({
      platform: "local",
      externalId: "obs_rec_01",
      channel: "StreamerLocal",
      title: "Partidaza Valorant",
      game: "Valorant",
      durationSec: 180,
      recordedAt: new Date().toISOString(),
      thumbnailUrl: null,
      vodUrl: null,
      localPath: join(tempDir, "fake_obs.mp4"),
      status: "awaiting_review",
    });
    writeFileSync(vod.localPath!, Buffer.alloc(128, 1));

    srv.repos.timelines.upsert({
      vodId: vod.id,
      durationSec: 180,
      waveform: [0.2, 0.8, 0.4],
      heatmap: [
        { t: 0, score: 20 },
        { t: 90, score: 92 },
      ],
      silences: [{ startSec: 30, endSec: 50, durationSec: 20 }],
      chatCount: 150,
      segmentCount: 2,
    });

    const [hw] = srv.repos.hype.replaceForVod(vod.id, [
      {
        vodId: vod.id,
        startSec: 85,
        endSec: 108,
        score: 92,
        vodDurationSec: 180,
        signals: {
          chatVelocity: 0.9,
          emoteDensity: 0.8,
          audioRms: 0.95,
          keywords: 1.0,
          matchedKeywords: ["jugada"],
          peakAtSec: 94,
        },
      },
    ]);

    srv.repos.transcripts.replaceForVod(vod.id, [
      {
        startSec: 88,
        endSec: 95,
        text: "Qué clutch increíble amigos",
        words: [
          { start: 88, end: 89, word: "Qué" },
          { start: 89, end: 91, word: "clutch" },
          { start: 91, end: 93, word: "increíble" },
        ],
      },
    ]);

    const clip = srv.repos.clips.create({
      vodId: vod.id,
      hypeWindowId: hw!.id,
      templateId: tpls[0]!.id,
      kind: "short",
      startSec: 86,
      endSec: 104,
      title: "Clutch Valorant",
      status: "candidate",
    });

    // Edición en vivo de palabras de subtítulo en el Review Studio
    const editSubsRes = await srv.app.inject({
      method: "PATCH",
      url: `/api/clips/${clip.id}`,
      payload: {
        wordsOverride: [
          { start: 88, end: 89, word: "¡QUÉ" },
          { start: 89, end: 91, word: "CLUTCHAZO!" },
        ],
      },
    });
    assert.equal(editSubsRes.statusCode, 200);

    const fakeVerticalMp4 = join(tempDir, "out_9x16.mp4");
    const fakeLongformMp4 = join(tempDir, "out_16x9.mp4");
    const fakeThumb = join(tempDir, "thumb0.jpg");
    writeFileSync(fakeVerticalMp4, Buffer.alloc(256, 7));
    writeFileSync(fakeLongformMp4, Buffer.alloc(512, 9));
    writeFileSync(fakeThumb, Buffer.alloc(64, 3));

    let receivedWordsCount = 0;
    const stubWorker = {
      renderVertical: async (params: { words: unknown[] }) => {
        receivedWordsCount = params.words.length;
        return {
          clipId: clip.id,
          renderPath: fakeVerticalMp4,
          subtitleAssPath: join(tempDir, "clip.ass"),
          encoderUsed: "h264_nvenc",
          durationSec: 18,
          sizeBytes: 256,
        };
      },
      extractThumbnails: async () => ({
        vodId: vod.id,
        frames: [
          { index: 0, atSec: 94, path: fakeThumb, heuristicScore: 88.5, heuristicReason: "Alta nitidez" },
        ],
      }),
      renderLongform: async () => ({
        vodId: vod.id,
        renderPath: fakeLongformMp4,
        encoderUsed: "h264_nvenc",
        durationSec: 172,
        sizeBytes: 512,
        partsMerged: 3,
      }),
    } as unknown as MediaWorkerClient;

    const svc = new RenderAndLongformService(cfg, srv.repos, stubWorker, srv.aiRouter, srv.events);

    // Renderizar vertical 9:16 verificando que recibe las palabras editadas por el usuario (2 palabras)
    const vOut = await svc.renderVerticalClip(clip.id, { burnSubtitles: true });
    assert.equal(receivedWordsCount, 2);
    assert.equal(vOut.encoderUsed, "h264_nvenc");
    assert.equal(vOut.clip.status, "rendered");

    const stream9x16 = await srv.app.inject({
      method: "GET",
      url: `/api/clips/${clip.id}/stream-render`,
      headers: { range: "bytes=0-15" },
    });
    assert.equal(stream9x16.statusCode, 206);
    assert.equal(stream9x16.rawPayload.byteLength, 16);

    // Planificar y renderizar Capítulo Largo 16:9
    const planned = await svc.planLongform(vod.id, 5.0);
    assert.ok(planned.teaser !== null);
    assert.ok(planned.savedSilenceSec > 15);
    assert.equal(planned.thumbnails.length, 1);
    assert.equal(planned.chapters[0]?.atSec, 0);

    const renderedLf = await svc.renderLongform(vod.id);
    assert.equal(renderedLf.status, "rendered");
    assert.equal(renderedLf.encoderUsed, "h264_nvenc");
  } finally {
    await srv.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  ClipCandidate,
  LongformChapter,
  LongformInterval,
  LongformThumbnailCandidate,
  RenderVerticalRequest,
  SilenceInterval,
  SubtitleWord,
  VodLongformProject,
} from "@clipforge/shared";
import type { AppConfig } from "../config.js";
import type { Repositories } from "../db/repositories/index.js";
import type { EventBus } from "../lib/events.js";
import type { AIProviderRouter } from "../providers/ai/index.js";
import type { MediaWorkerClient } from "./mediaWorkerClient.js";

/**
 * Resta silencios largos (`>= minCutSec`) de `[0, durationSec]` dejando `padSec` de margen natural.
 */
export function buildKeepIntervalsFromSilences(
  durationSec: number,
  silences: readonly SilenceInterval[],
  minCutSec = 5.0,
  padSec = 0.35,
): { intervals: LongformInterval[]; savedSec: number } {
  if (durationSec <= 0) return { intervals: [], savedSec: 0 };

  const cuts = silences
    .filter((s) => s.durationSec >= minCutSec)
    .map((s) => ({
      start: Math.max(0, s.startSec + padSec),
      end: Math.min(durationSec, s.endSec - padSec),
    }))
    .filter((c) => c.end - c.start >= 1.0)
    .sort((a, b) => a.start - b.start);

  const intervals: LongformInterval[] = [];
  let cursor = 0;
  let savedSec = 0;

  for (const cut of cuts) {
    if (cut.start > cursor + 0.4) {
      intervals.push({
        startSec: Math.round(cursor * 1000) / 1000,
        endSec: Math.round(cut.start * 1000) / 1000,
        kind: "content",
      });
    }
    if (cut.end > cursor) {
      savedSec += Math.max(0, cut.end - Math.max(cursor, cut.start));
      cursor = cut.end;
    }
  }

  if (durationSec - cursor > 0.4) {
    intervals.push({
      startSec: Math.round(cursor * 1000) / 1000,
      endSec: Math.round(durationSec * 1000) / 1000,
      kind: "content",
    });
  }

  if (intervals.length === 0) {
    intervals.push({ startSec: 0, endSec: durationSec, kind: "content" });
    savedSec = 0;
  }

  return { intervals, savedSec: Math.round(savedSec * 100) / 100 };
}

/**
 * Mapea un timestamp del VOD original al nuevo tiempo del vídeo largo editado (con teaser inicial y sin silencios).
 */
export function mapOriginalSecToEditedSec(origSec: number, intervals: readonly LongformInterval[]): number {
  let acc = 0;
  for (const it of intervals) {
    const dur = it.endSec - it.startSec;
    if (it.kind === "teaser") {
      acc += dur;
      continue;
    }
    if (origSec < it.startSec) {
      return Math.round(acc * 10) / 10;
    }
    if (origSec >= it.startSec && origSec <= it.endSec) {
      return Math.round((acc + (origSec - it.startSec)) * 10) / 10;
    }
    acc += dur;
  }
  return Math.round(acc * 10) / 10;
}

export class RenderAndLongformService {
  constructor(
    private readonly config: AppConfig,
    private readonly repos: Repositories,
    private readonly worker: MediaWorkerClient,
    private readonly aiRouter: AIProviderRouter,
    private readonly events: EventBus,
  ) {}

  private vodWorkspaceDir(vodId: string): string {
    const customWs = this.repos.settings.get("storage").workspaceDir;
    const base = customWs?.trim() ? resolve(customWs.trim()) : join(this.config.dataDir, "workspace");
    const dir = join(base, "vods", vodId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** Extrae palabras palabra-por-palabra del clip (respetando `wordsOverride` editado en el Review Studio). */
  collectClipWords(vodId: string, clip: ClipCandidate): SubtitleWord[] {
    if (clip.wordsOverride && clip.wordsOverride.length > 0) {
      return clip.wordsOverride;
    }
    const segs = this.repos.transcripts.listInRange(vodId, clip.startSec, clip.endSec);
    const words: SubtitleWord[] = [];

    for (const seg of segs) {
      if (seg.words.length > 0) {
        for (const w of seg.words) {
          if (w.end >= clip.startSec - 0.05 && w.start <= clip.endSec + 0.05) {
            words.push(w);
          }
        }
      } else {
        // Síntesis proporcional por palabra si un segmento careciera de word_timestamps
        const tokens = seg.text.split(/\s+/).filter(Boolean);
        if (tokens.length === 0) continue;
        const s0 = Math.max(clip.startSec, seg.startSec);
        const s1 = Math.min(clip.endSec, Math.max(s0 + 0.3, seg.endSec));
        const step = (s1 - s0) / tokens.length;
        tokens.forEach((tok, idx) => {
          words.push({
            start: Math.round((s0 + idx * step) * 1000) / 1000,
            end: Math.round((s0 + (idx + 1) * step) * 1000) / 1000,
            word: tok,
          });
        });
      }
    }
    return words;
  }

  async renderVerticalClip(clipId: string, opts: RenderVerticalRequest = {}): Promise<{
    clip: ClipCandidate;
    encoderUsed: string;
    sizeBytes: number;
  }> {
    const clip = this.repos.clips.getById(clipId);
    if (!clip) throw new Error("Clip no encontrado");
    const vod = this.repos.vods.getById(clip.vodId);
    if (!vod) throw new Error("VOD del clip no encontrado");

    const tplId = opts.templateId ?? clip.templateId;
    const template =
      (tplId ? this.repos.templates.getById(tplId) : null) ??
      this.repos.templates.resolveForGame(vod.game) ??
      this.repos.templates.list()[0];
    if (!template) {
      throw new Error("No hay ninguna plantilla 9:16 disponible en SQLite");
    }

    const layout = opts.subtitleStyleOverride
      ? {
          ...template.layout,
          subtitles: { ...template.layout.subtitles, ...opts.subtitleStyleOverride },
        }
      : template.layout;

    const words = this.collectClipWords(vod.id, clip);
    const outDir = join(this.vodWorkspaceDir(vod.id), "renders");
    mkdirSync(outDir, { recursive: true });

    this.repos.clips.update(clipId, { status: "rendering", templateId: template.id });
    const job = this.repos.jobs.enqueue(
      "render_vertical",
      { clipId, templateId: template.id },
      vod.id,
      `Renderizando vertical 9:16 "${clip.title}" con plantilla ${template.name}...`,
    );
    this.events.broadcast({
      type: "job.updated",
      job: this.repos.jobs.updateProgress(job.id, { status: "running", progress: 0.2 })!,
    });

    try {
      const res = await this.worker.renderVertical({
        clipId: clip.id,
        startSec: clip.startSec,
        endSec: clip.endSec,
        layout,
        words,
        burnSubtitles: opts.burnSubtitles ?? true,
        outputDir: outDir,
        localPath: vod.localPath,
        sourceUrl: vod.vodUrl,
      });

      const updated = this.repos.clips.setRenderResult(clip.id, {
        renderPath: res.renderPath,
        subtitleAssPath: res.subtitleAssPath,
        encoderUsed: res.encoderUsed,
        status: "rendered",
      })!;

      this.repos.vods.addAsset(vod.id, "render", res.renderPath, res.sizeBytes, {
        clipId: clip.id,
        aspect: "9:16",
        encoderUsed: res.encoderUsed,
      });
      if (res.subtitleAssPath) {
        this.repos.vods.addAsset(vod.id, "subtitle_ass", res.subtitleAssPath, null, { clipId: clip.id });
      }

      const doneJob = this.repos.jobs.updateProgress(job.id, {
        status: "succeeded",
        progress: 1,
        message: `Short 9:16 renderizado (${res.encoderUsed})`,
        result: { renderPath: res.renderPath, encoderUsed: res.encoderUsed, sizeBytes: res.sizeBytes },
      })!;
      this.events.broadcast({ type: "job.updated", job: doneJob });

      return { clip: updated, encoderUsed: res.encoderUsed, sizeBytes: res.sizeBytes };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.repos.clips.setRenderResult(clip.id, {
        renderPath: clip.renderPath,
        subtitleAssPath: clip.subtitleAssPath,
        encoderUsed: null,
        status: "failed",
      });
      const failJob = this.repos.jobs.updateProgress(job.id, {
        status: "failed",
        message: `Fallo renderizando 9:16: ${msg}`,
        error: msg,
      })!;
      this.events.broadcast({ type: "job.updated", job: failJob });
      throw err;
    }
  }

  async planLongform(vodId: string, minSilenceCutSec = 5.0): Promise<VodLongformProject> {
    const vod = this.repos.vods.getById(vodId);
    if (!vod) throw new Error("VOD no encontrado");
    const timeline = this.repos.timelines.getByVodId(vodId);
    if (!timeline) {
      throw new Error("Ejecuta primero el análisis Fase 1 del VOD para obtener silencios, transcripción y Hype Score.");
    }

    const workDir = this.vodWorkspaceDir(vodId);
    const hypeWindows = this.repos.hype.listByVod(vodId);

    // 1) Auto-teaser inicial con el momento de mayor Hype Score (10-15s)
    const topWindow = hypeWindows[0] ?? null;
    let teaser: VodLongformProject["teaser"] = null;
    const prefixIntervals: LongformInterval[] = [];
    if (topWindow && timeline.durationSec >= 25) {
      const peak = topWindow.signals.peakAtSec ?? (topWindow.startSec + topWindow.endSec) / 2;
      const tStart = Math.max(topWindow.startSec, Math.max(0, peak - 4));
      const tEnd = Math.min(timeline.durationSec, Math.min(topWindow.endSec, tStart + 14));
      if (tEnd - tStart >= 3) {
        teaser = {
          startSec: Math.round(tStart * 100) / 100,
          endSec: Math.round(tEnd * 100) / 100,
          hypeScore: topWindow.score,
        };
        prefixIntervals.push({ startSec: teaser.startSec, endSec: teaser.endSec, kind: "teaser" });
      }
    }

    // 2) Eliminación de pausas/pantallas BRB y silencios largos
    const { intervals: contentIntervals, savedSec } = buildKeepIntervalsFromSilences(
      timeline.durationSec,
      timeline.silences,
      minSilenceCutSec,
    );
    const keepIntervals: LongformInterval[] = [...prefixIntervals, ...contentIntervals];
    const finalDurationSec =
      Math.round(keepIntervals.reduce((acc, it) => acc + (it.endSec - it.startSec), 0) * 100) / 100;

    // 3) Extracción de 5 fotogramas candidatos a miniatura + evaluación visual multimodal
    const thumbTimestamps: number[] = [];
    for (const hw of hypeWindows.slice(0, 5)) {
      const t = hw.signals.peakAtSec ?? (hw.startSec + hw.endSec) / 2;
      thumbTimestamps.push(Math.min(Math.max(0.5, t), Math.max(0.5, timeline.durationSec - 0.5)));
    }
    while (thumbTimestamps.length < 5 && timeline.durationSec > 1) {
      const ratio = (thumbTimestamps.length + 1) / 6;
      thumbTimestamps.push(Math.round(timeline.durationSec * ratio * 100) / 100);
    }

    let thumbnails: LongformThumbnailCandidate[] = [];
    let selectedThumbnailIdx = 0;
    let suggestedOverlayText: string | null = null;

    try {
      const extracted = await this.worker.extractThumbnails({
        vodId,
        timestampsSec: thumbTimestamps.slice(0, 5),
        outputDir: workDir,
        localPath: vod.localPath,
        sourceUrl: vod.vodUrl,
      });

      thumbnails = extracted.frames.map((f) => ({
        index: f.index,
        atSec: f.atSec,
        path: f.path,
        score: f.heuristicScore,
        reason: f.heuristicReason,
      }));

      for (const f of thumbnails) {
        this.repos.vods.addAsset(vodId, "thumbnail_frame", f.path, null, { atSec: f.atSec, score: f.score });
      }

      if (thumbnails.length > 0) {
        // Evaluación visual multimodal (Antigravity CLI -> Copilot Vision -> Ollama Vision, con fallback heurístico SciPy)
        try {
          const aiThumb = await this.aiRouter.execute({
            task: "thumbnail_selection",
            vodId,
            language: this.repos.settings.get("mediaWorker").whisperLanguage === "en" ? "en" : "es",
            input: {
              framePaths: thumbnails.map((t) => t.path),
              vodTitle: vod.title,
              game: vod.game,
            },
          });
          const rankMap = new Map(aiThumb.data.ranking.map((r) => [r.index, r]));
          thumbnails = thumbnails.map((t) => {
            const r = rankMap.get(t.index);
            return r ? { ...t, score: r.score, reason: `${r.reason} (${aiThumb.provider})` } : t;
          });
          if (aiThumb.data.bestIndex >= 0 && aiThumb.data.bestIndex < thumbnails.length) {
            selectedThumbnailIdx = aiThumb.data.bestIndex;
          }
          suggestedOverlayText = aiThumb.data.suggestedOverlayText;
        } catch {
          // Fallback local: elegir la de mayor nitidez/contraste Laplaciano calculado por SciPy
          let best = 0;
          for (let i = 1; i < thumbnails.length; i++) {
            if ((thumbnails[i]?.score ?? 0) > (thumbnails[best]?.score ?? 0)) best = i;
          }
          selectedThumbnailIdx = best;
        }
      }
    } catch {
      // Si el VOD es una URL ficticia sin vídeo accesible en disco/red, dejamos lista vacía sin romper el plan de capítulos
      thumbnails = [];
    }

    // 4) Generación de timestamps de capítulos ajustados al nuevo reloj sin silencios
    const allSegments = this.repos.transcripts.listByVod(vodId);
    const stride = Math.max(1, Math.ceil(allSegments.length / 80));
    const outline = allSegments
      .filter((_, i) => i % stride === 0)
      .map((s) => ({
        atSec: mapOriginalSecToEditedSec(s.startSec, keepIntervals),
        text: s.text,
      }));

    let chapters: LongformChapter[] = [];
    if (outline.length > 0) {
      try {
        const aiCh = await this.aiRouter.execute({
          task: "chapter_structuring",
          vodId,
          language: this.repos.settings.get("mediaWorker").whisperLanguage === "en" ? "en" : "es",
          input: {
            vodTitle: vod.title,
            game: vod.game,
            durationSec: finalDurationSec,
            outline,
          },
        });
        chapters = aiCh.data.chapters.sort((a, b) => a.atSec - b.atSec);
      } catch {
        // Fallback local determinista: capítulo 00:00 + picos de Hype remapeados al timeline editado
        chapters = [{ atSec: 0, title: teaser ? "Teaser & Inicio" : "Inicio del directo" }];
        for (const [idx, hw] of [...hypeWindows].sort((a, b) => a.startSec - b.startSec).slice(0, 8).entries()) {
          const mapped = mapOriginalSecToEditedSec(hw.startSec, keepIntervals);
          if (mapped >= 15 && chapters.every((c) => Math.abs(c.atSec - mapped) >= 20)) {
            const snippet = this.repos.transcripts
              .listInRange(vodId, hw.startSec, hw.endSec)
              .map((s) => s.text)
              .join(" ")
              .trim();
            chapters.push({
              atSec: Math.floor(mapped),
              title: snippet ? snippet.slice(0, 56) : `Momento destacado #${idx + 1}`,
            });
          }
        }
      }
    } else {
      chapters = [{ atSec: 0, title: teaser ? "Teaser & Inicio" : "Inicio" }];
    }

    if (chapters[0]?.atSec !== 0) {
      chapters.unshift({ atSec: 0, title: teaser ? "Teaser inicial" : "Introducción" });
    }

    return this.repos.longform.upsert({
      vodId,
      teaser,
      keepIntervals,
      chapters,
      thumbnails,
      selectedThumbnailIdx,
      suggestedOverlayText,
      originalDurationSec: timeline.durationSec,
      finalDurationSec,
      savedSilenceSec: savedSec,
      renderPath: null,
      encoderUsed: null,
      status: "planned",
      error: null,
    });
  }

  async renderLongform(vodId: string): Promise<VodLongformProject> {
    const vod = this.repos.vods.getById(vodId);
    if (!vod) throw new Error("VOD no encontrado");

    const project = this.repos.longform.getByVodId(vodId) ?? (await this.planLongform(vodId));
    const outDir = join(this.vodWorkspaceDir(vodId), "renders");
    mkdirSync(outDir, { recursive: true });

    this.repos.longform.updateRenderState(vodId, { status: "rendering", error: null });
    const job = this.repos.jobs.enqueue(
      "build_chapters",
      { vodId, intervals: project.keepIntervals.length },
      vodId,
      `Renderizando capítulo largo 16:9 (${project.keepIntervals.length} tramos sin silencios)...`,
    );
    this.events.broadcast({
      type: "job.updated",
      job: this.repos.jobs.updateProgress(job.id, { status: "running", progress: 0.15 })!,
    });

    try {
      const res = await this.worker.renderLongform({
        vodId,
        intervals: project.keepIntervals,
        outputDir: outDir,
        localPath: vod.localPath,
        sourceUrl: vod.vodUrl,
      });

      this.repos.vods.addAsset(vodId, "render", res.renderPath, res.sizeBytes, {
        aspect: "16:9",
        kind: "longform",
        encoderUsed: res.encoderUsed,
      });

      const updated = this.repos.longform.updateRenderState(vodId, {
        status: "rendered",
        renderPath: res.renderPath,
        encoderUsed: res.encoderUsed,
        error: null,
      })!;

      const doneJob = this.repos.jobs.updateProgress(job.id, {
        status: "succeeded",
        progress: 1,
        message: `Capítulo largo YouTube renderizado (${res.encoderUsed})`,
        result: { renderPath: res.renderPath, encoderUsed: res.encoderUsed, sizeBytes: res.sizeBytes },
      })!;
      this.events.broadcast({ type: "job.updated", job: doneJob });
      return updated;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.repos.longform.updateRenderState(vodId, { status: "failed", error: msg });
      const failJob = this.repos.jobs.updateProgress(job.id, {
        status: "failed",
        message: `Fallo renderizando vídeo largo: ${msg}`,
        error: msg,
      })!;
      this.events.broadcast({ type: "job.updated", job: failJob });
      throw err;
    }
  }
}

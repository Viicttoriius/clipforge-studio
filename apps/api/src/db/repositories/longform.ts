import {
  VodLongformProjectSchema,
  type LongformChapter,
  type LongformInterval,
  type LongformThumbnailCandidate,
  type VodLongformProject,
} from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { nowIso, parseJson, toJson } from "./util.js";

interface LongformRow {
  vod_id: string;
  teaser_json: string | null;
  keep_intervals_json: string;
  chapters_json: string;
  thumbnails_json: string;
  selected_thumbnail_idx: number;
  suggested_overlay_text: string | null;
  original_duration_sec: number;
  final_duration_sec: number;
  saved_silence_sec: number;
  render_path: string | null;
  encoder_used: string | null;
  status: string;
  error: string | null;
  updated_at: string;
}

const mapRow = (r: LongformRow): VodLongformProject =>
  VodLongformProjectSchema.parse({
    vodId: r.vod_id,
    teaser: r.teaser_json ? parseJson(r.teaser_json, null) : null,
    keepIntervals: parseJson<LongformInterval[]>(r.keep_intervals_json, []),
    chapters: parseJson<LongformChapter[]>(r.chapters_json, []),
    thumbnails: parseJson<LongformThumbnailCandidate[]>(r.thumbnails_json, []),
    selectedThumbnailIdx: r.selected_thumbnail_idx,
    suggestedOverlayText: r.suggested_overlay_text,
    originalDurationSec: r.original_duration_sec,
    finalDurationSec: r.final_duration_sec,
    savedSilenceSec: r.saved_silence_sec,
    renderPath: r.render_path,
    encoderUsed: r.encoder_used,
    status: r.status,
    error: r.error,
    updatedAt: r.updated_at,
  });

export class LongformProjectRepository {
  constructor(private readonly db: Database) {}

  getByVodId(vodId: string): VodLongformProject | null {
    const r = this.db
      .prepare("SELECT * FROM vod_longform_projects WHERE vod_id = ?")
      .get(vodId) as LongformRow | undefined;
    return r ? mapRow(r) : null;
  }

  upsert(input: Omit<VodLongformProject, "updatedAt">): VodLongformProject {
    const ts = nowIso();
    const row = this.db
      .prepare(
        `INSERT INTO vod_longform_projects (
          vod_id, teaser_json, keep_intervals_json, chapters_json, thumbnails_json,
          selected_thumbnail_idx, suggested_overlay_text, original_duration_sec,
          final_duration_sec, saved_silence_sec, render_path, encoder_used, status, error, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(vod_id) DO UPDATE SET
          teaser_json = excluded.teaser_json,
          keep_intervals_json = excluded.keep_intervals_json,
          chapters_json = excluded.chapters_json,
          thumbnails_json = excluded.thumbnails_json,
          selected_thumbnail_idx = excluded.selected_thumbnail_idx,
          suggested_overlay_text = excluded.suggested_overlay_text,
          original_duration_sec = excluded.original_duration_sec,
          final_duration_sec = excluded.final_duration_sec,
          saved_silence_sec = excluded.saved_silence_sec,
          render_path = excluded.render_path,
          encoder_used = excluded.encoder_used,
          status = excluded.status,
          error = excluded.error,
          updated_at = excluded.updated_at
        RETURNING *`,
      )
      .get(
        input.vodId,
        input.teaser ? toJson(input.teaser) : null,
        toJson(input.keepIntervals),
        toJson(input.chapters),
        toJson(input.thumbnails),
        input.selectedThumbnailIdx,
        input.suggestedOverlayText,
        input.originalDurationSec,
        input.finalDurationSec,
        input.savedSilenceSec,
        input.renderPath,
        input.encoderUsed,
        input.status,
        input.error,
        ts,
      ) as LongformRow;
    return mapRow(row);
  }

  selectThumbnail(vodId: string, index: number): VodLongformProject | null {
    const existing = this.getByVodId(vodId);
    if (!existing) return null;
    const clamped = Math.max(0, Math.min(Math.max(0, existing.thumbnails.length - 1), index));
    const row = this.db
      .prepare(
        "UPDATE vod_longform_projects SET selected_thumbnail_idx = ?, updated_at = ? WHERE vod_id = ? RETURNING *",
      )
      .get(clamped, nowIso(), vodId) as LongformRow | undefined;
    return row ? mapRow(row) : null;
  }

  updateRenderState(
    vodId: string,
    patch: {
      status: VodLongformProject["status"];
      renderPath?: string | null;
      encoderUsed?: string | null;
      error?: string | null;
    },
  ): VodLongformProject | null {
    const existing = this.getByVodId(vodId);
    if (!existing) return null;
    const row = this.db
      .prepare(
        `UPDATE vod_longform_projects SET
          status = ?,
          render_path = ?,
          encoder_used = ?,
          error = ?,
          updated_at = ?
         WHERE vod_id = ? RETURNING *`,
      )
      .get(
        patch.status,
        patch.renderPath !== undefined ? patch.renderPath : existing.renderPath,
        patch.encoderUsed !== undefined ? patch.encoderUsed : existing.encoderUsed,
        patch.error !== undefined ? patch.error : existing.error,
        nowIso(),
        vodId,
      ) as LongformRow | undefined;
    return row ? mapRow(row) : null;
  }
}

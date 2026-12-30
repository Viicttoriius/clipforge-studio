import {
  ClipCandidateSchema,
  ClipUpdateSchema,
  type AIProviderId,
  type ClipCandidate,
  type ClipKind,
  type ClipStatus,
  type ClipTrim,
  type ClipUpdate,
  type SubtitleWord,
} from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { newId, nowIso, parseJson, toJson } from "./util.js";

interface ClipRow {
  id: string;
  vod_id: string;
  hype_window_id: string | null;
  template_id: string | null;
  kind: string;
  start_sec: number;
  end_sec: number;
  title: string;
  description: string;
  hashtags_json: string;
  ai_score: number | null;
  ai_provider: string | null;
  ai_rationale: string | null;
  words_override_json: string | null;
  subtitle_ass_path: string | null;
  render_path: string | null;
  encoder_used?: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

const mapClip = (r: ClipRow): ClipCandidate =>
  ClipCandidateSchema.parse({
    id: r.id,
    vodId: r.vod_id,
    hypeWindowId: r.hype_window_id,
    templateId: r.template_id,
    kind: r.kind,
    startSec: r.start_sec,
    endSec: r.end_sec,
    title: r.title,
    description: r.description,
    hashtags: parseJson<string[]>(r.hashtags_json, []),
    aiScore: r.ai_score,
    aiProvider: r.ai_provider,
    aiRationale: r.ai_rationale,
    wordsOverride: r.words_override_json ? parseJson<SubtitleWord[] | null>(r.words_override_json, null) : null,
    subtitleAssPath: r.subtitle_ass_path,
    renderPath: r.render_path,
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });

export interface ClipCreateInput {
  vodId: string;
  hypeWindowId?: string | null;
  templateId?: string | null;
  kind: ClipKind;
  startSec: number;
  endSec: number;
  title: string;
  description?: string;
  hashtags?: string[];
  aiScore?: number | null;
  aiProvider?: AIProviderId | null;
  aiRationale?: string | null;
  status?: ClipStatus;
}

export class ClipRepository {
  constructor(private readonly db: Database) {}

  list(filter: { vodId?: string; status?: ClipStatus; limit?: number } = {}): ClipCandidate[] {
    const where: string[] = [];
    const params: Record<string, unknown> = { limit: filter.limit ?? 100 };
    if (filter.vodId) {
      where.push("vod_id = @vodId");
      params.vodId = filter.vodId;
    }
    if (filter.status) {
      where.push("status = @status");
      params.status = filter.status;
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM clip_candidates ${whereSql} ORDER BY COALESCE(ai_score, 0) DESC, created_at DESC LIMIT @limit`)
      .all(params) as ClipRow[];
    return rows.map(mapClip);
  }

  getById(id: string): ClipCandidate | null {
    const r = this.db.prepare("SELECT * FROM clip_candidates WHERE id = ?").get(id) as ClipRow | undefined;
    return r ? mapClip(r) : null;
  }

  create(input: ClipCreateInput): ClipCandidate {
    const id = newId();
    const ts = nowIso();
    const row = this.db
      .prepare(
        `INSERT INTO clip_candidates (
          id, vod_id, hype_window_id, template_id, kind, start_sec, end_sec,
          title, description, hashtags_json, ai_score, ai_provider, ai_rationale,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING *`,
      )
      .get(
        id,
        input.vodId,
        input.hypeWindowId ?? null,
        input.templateId ?? null,
        input.kind,
        input.startSec,
        input.endSec,
        input.title,
        input.description ?? "",
        toJson(input.hashtags ?? []),
        input.aiScore ?? null,
        input.aiProvider ?? null,
        input.aiRationale ?? null,
        input.status ?? "candidate",
        ts,
        ts,
      ) as ClipRow;
    return mapClip(row);
  }

  update(id: string, patch: ClipUpdate): ClipCandidate | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const p = ClipUpdateSchema.parse(patch);
    const startSec = p.startSec ?? existing.startSec;
    const endSec = p.endSec ?? existing.endSec;
    if (endSec <= startSec) {
      throw new Error("endSec debe ser mayor que startSec");
    }
    const wordsOverride =
      p.wordsOverride !== undefined ? p.wordsOverride : existing.wordsOverride;
    const row = this.db
      .prepare(
        `UPDATE clip_candidates SET
          title = ?, description = ?, hashtags_json = ?, template_id = ?,
          words_override_json = ?, status = ?, start_sec = ?, end_sec = ?, updated_at = ?
         WHERE id = ? RETURNING *`,
      )
      .get(
        p.title ?? existing.title,
        p.description ?? existing.description,
        toJson(p.hashtags ?? existing.hashtags),
        p.templateId !== undefined ? p.templateId : existing.templateId,
        wordsOverride ? toJson(wordsOverride) : null,
        p.status ?? existing.status,
        startSec,
        endSec,
        nowIso(),
        id,
      ) as ClipRow;
    return mapClip(row);
  }

  setRenderResult(
    id: string,
    result: {
      renderPath: string | null;
      subtitleAssPath: string | null;
      encoderUsed: string | null;
      status: ClipStatus;
    },
  ): ClipCandidate | null {
    const row = this.db
      .prepare(
        `UPDATE clip_candidates SET
          render_path = ?, subtitle_ass_path = ?, encoder_used = ?, status = ?, updated_at = ?
         WHERE id = ? RETURNING *`,
      )
      .get(result.renderPath, result.subtitleAssPath, result.encoderUsed, result.status, nowIso(), id) as
      | ClipRow
      | undefined;
    return row ? mapClip(row) : null;
  }

  deleteUnapprovedForVod(vodId: string): number {
    return this.db
      .prepare("DELETE FROM clip_candidates WHERE vod_id = ? AND status = 'candidate'")
      .run(vodId).changes;
  }

  trim(id: string, delta: ClipTrim): ClipCandidate | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const startSec = Math.max(0, Number((existing.startSec + delta.startDeltaSec).toFixed(3)));
    const endSec = Number((existing.endSec + delta.endDeltaSec).toFixed(3));
    if (endSec - startSec < 1) {
      throw new Error("El clip resultante no puede durar menos de 1 segundo");
    }
    return this.update(id, { startSec, endSec });
  }
}

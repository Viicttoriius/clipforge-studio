import { PublishJobSchema, ApproveAndScheduleSchema, type ApproveAndSchedule, type PublishJob, type PublishJobStatus } from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { newId, nowIso, parseJson, toJson } from "./util.js";

interface PublishRow {
  id: string;
  clip_id: string;
  target: string;
  privacy: string;
  scheduled_at: string | null;
  status: string;
  metadata_json: string;
  external_id: string | null;
  external_url: string | null;
  attempts: number;
  error: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

const mapPublish = (r: PublishRow): PublishJob =>
  PublishJobSchema.parse({
    id: r.id,
    clipId: r.clip_id,
    target: r.target,
    privacy: r.privacy,
    scheduledAt: r.scheduled_at,
    status: r.status,
    metadata: parseJson(r.metadata_json, { title: "Sin título" }),
    externalId: r.external_id,
    externalUrl: r.external_url,
    attempts: r.attempts,
    error: r.error,
    approvedAt: r.approved_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });

export class PublishJobRepository {
  constructor(private readonly db: Database) {}

  list(limit = 100): PublishJob[] {
    const rows = this.db
      .prepare("SELECT * FROM publish_jobs ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT ?")
      .all(limit) as PublishRow[];
    return rows.map(mapPublish);
  }

  getById(id: string): PublishJob | null {
    const r = this.db.prepare("SELECT * FROM publish_jobs WHERE id = ?").get(id) as PublishRow | undefined;
    return r ? mapPublish(r) : null;
  }

  listDueJobs(nowIsoStr: string): PublishJob[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM publish_jobs
         WHERE status = 'queued'
            OR (status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ?)
         ORDER BY created_at ASC`,
      )
      .all(nowIsoStr) as PublishRow[];
    return rows.map(mapPublish);
  }

  approveAndSchedule(input: ApproveAndSchedule): PublishJob {
    const v = ApproveAndScheduleSchema.parse(input);
    const id = newId();
    const ts = nowIso();
    const status: PublishJobStatus = v.privacy === "scheduled" ? "scheduled" : "queued";
    const row = this.db
      .prepare(
        `INSERT INTO publish_jobs (
          id, clip_id, target, privacy, scheduled_at, status, metadata_json,
          attempts, approved_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?) RETURNING *`,
      )
      .get(id, v.clipId, v.target, v.privacy, v.scheduledAt, status, toJson(v.metadata), ts, ts, ts) as PublishRow;
    return mapPublish(row);
  }

  updateStatus(
    id: string,
    status: PublishJobStatus,
    extra: { externalId?: string | null; externalUrl?: string | null; error?: string | null } = {},
  ): PublishJob | null {
    const row = this.db
      .prepare(
        `UPDATE publish_jobs SET
          status = ?,
          external_id = COALESCE(?, external_id),
          external_url = COALESCE(?, external_url),
          error = ?,
          attempts = attempts + CASE WHEN ? IN ('uploading', 'failed') THEN 1 ELSE 0 END,
          updated_at = ?
         WHERE id = ? RETURNING *`,
      )
      .get(status, extra.externalId ?? null, extra.externalUrl ?? null, extra.error ?? null, status, nowIso(), id) as
      | PublishRow
      | undefined;
    return row ? mapPublish(row) : null;
  }
}

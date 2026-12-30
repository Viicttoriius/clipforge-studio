import { JobSchema, type Job, type JobStatus, type JobType } from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { newId, nowIso, parseJson, toJson } from "./util.js";

interface JobRow {
  id: string;
  type: string;
  vod_id: string | null;
  status: string;
  progress: number;
  message: string | null;
  payload_json: string;
  result_json: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

const mapJob = (r: JobRow): Job =>
  JobSchema.parse({
    id: r.id,
    type: r.type,
    vodId: r.vod_id,
    status: r.status,
    progress: r.progress,
    message: r.message,
    payload: parseJson(r.payload_json, {}),
    result: r.result_json ? parseJson(r.result_json, null) : null,
    error: r.error,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  });

export class JobRepository {
  constructor(private readonly db: Database) {}

  listRecent(limit = 50): Job[] {
    const rows = this.db
      .prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?")
      .all(limit) as JobRow[];
    return rows.map(mapJob);
  }

  enqueue(type: JobType, payload: Record<string, unknown> = {}, vodId: string | null = null, message: string | null = null): Job {
    const id = newId();
    const ts = nowIso();
    const row = this.db
      .prepare(
        `INSERT INTO jobs (id, type, vod_id, status, progress, message, payload_json, created_at)
         VALUES (?, ?, ?, 'queued', 0, ?, ?, ?) RETURNING *`,
      )
      .get(id, type, vodId, message, toJson(payload), ts) as JobRow;
    return mapJob(row);
  }

  updateProgress(
    id: string,
    patch: {
      status?: JobStatus;
      progress?: number;
      message?: string | null;
      result?: Record<string, unknown> | null;
      error?: string | null;
    },
  ): Job | null {
    const curr = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
    if (!curr) return null;
    const status = (patch.status ?? curr.status) as JobStatus;
    const ts = nowIso();
    const startedAt = curr.started_at ?? (status === "running" ? ts : null);
    const finishedAt =
      curr.finished_at ?? (status === "succeeded" || status === "failed" || status === "cancelled" ? ts : null);
    const row = this.db
      .prepare(
        `UPDATE jobs SET
          status = ?, progress = ?, message = ?, result_json = ?, error = ?, started_at = ?, finished_at = ?
         WHERE id = ? RETURNING *`,
      )
      .get(
        status,
        patch.progress ?? curr.progress,
        patch.message !== undefined ? patch.message : curr.message,
        patch.result !== undefined ? (patch.result ? toJson(patch.result) : null) : curr.result_json,
        patch.error !== undefined ? patch.error : curr.error,
        startedAt,
        finishedAt,
        id,
      ) as JobRow;
    return mapJob(row);
  }
}

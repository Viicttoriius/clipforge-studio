import {
  VodCreateSchema,
  VodSchema,
  type Vod,
  type VodAsset,
  type VodAssetKind,
  type VodCreate,
  type VodListQuery,
  type VodPipelineStatus,
} from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { newId, nowIso, parseJson, toJson } from "./util.js";

interface VodRow {
  id: string;
  platform: string;
  external_id: string;
  channel: string;
  title: string;
  game: string | null;
  duration_sec: number | null;
  recorded_at: string | null;
  thumbnail_url: string | null;
  vod_url: string | null;
  local_path: string | null;
  status: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

const mapVod = (r: VodRow): Vod =>
  VodSchema.parse({
    id: r.id,
    platform: r.platform,
    externalId: r.external_id,
    channel: r.channel,
    title: r.title,
    game: r.game,
    durationSec: r.duration_sec,
    recordedAt: r.recorded_at,
    thumbnailUrl: r.thumbnail_url,
    vodUrl: r.vod_url,
    localPath: r.local_path,
    status: r.status,
    error: r.error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });

export class VodRepository {
  constructor(private readonly db: Database) {}

  list(q: VodListQuery): { items: Vod[]; total: number } {
    const where: string[] = [];
    const params: Record<string, unknown> = { limit: q.limit, offset: q.offset };
    if (q.platform) {
      where.push("platform = @platform");
      params.platform = q.platform;
    }
    if (q.status) {
      where.push("status = @status");
      params.status = q.status;
    }
    if (q.search) {
      where.push(
        "(title LIKE @search ESCAPE '\\' OR channel LIKE @search ESCAPE '\\' OR IFNULL(game,'') LIKE @search ESCAPE '\\')",
      );
      params.search = `%${q.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    }
    const whereFinal = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM vods ${whereFinal} ORDER BY COALESCE(recorded_at, created_at) DESC LIMIT @limit OFFSET @offset`,
      )
      .all(params) as VodRow[];
    const { total } = this.db.prepare(`SELECT COUNT(*) AS total FROM vods ${whereFinal}`).get(params) as { total: number };
    return { items: rows.map(mapVod), total };
  }

  getById(id: string): Vod | null {
    const r = this.db.prepare("SELECT * FROM vods WHERE id = ?").get(id) as VodRow | undefined;
    return r ? mapVod(r) : null;
  }

  /** Inserta o actualiza metadatos por (platform, external_id) sin pisar el estado del pipeline. */
  upsert(input: VodCreate): Vod {
    const v = VodCreateSchema.parse(input);
    const ts = nowIso();
    const row = this.db
      .prepare(
        `INSERT INTO vods (id, platform, external_id, channel, title, game, duration_sec, recorded_at, thumbnail_url, vod_url, local_path, status, created_at, updated_at)
         VALUES (@id, @platform, @externalId, @channel, @title, @game, @durationSec, @recordedAt, @thumbnailUrl, @vodUrl, @localPath, @status, @ts, @ts)
         ON CONFLICT(platform, external_id) DO UPDATE SET
           channel = excluded.channel,
           title = excluded.title,
           game = COALESCE(excluded.game, vods.game),
           duration_sec = COALESCE(excluded.duration_sec, vods.duration_sec),
           recorded_at = COALESCE(excluded.recorded_at, vods.recorded_at),
           thumbnail_url = COALESCE(excluded.thumbnail_url, vods.thumbnail_url),
           vod_url = COALESCE(excluded.vod_url, vods.vod_url),
           local_path = COALESCE(excluded.local_path, vods.local_path),
           updated_at = excluded.updated_at
         RETURNING *`,
      )
      .get({ id: newId(), ts, ...v }) as VodRow;
    return mapVod(row);
  }

  setDuration(id: string, durationSec: number): Vod | null {
    const r = this.db
      .prepare("UPDATE vods SET duration_sec = ?, updated_at = ? WHERE id = ? RETURNING *")
      .get(durationSec, nowIso(), id) as VodRow | undefined;
    return r ? mapVod(r) : null;
  }

  setStatus(id: string, status: VodPipelineStatus, error: string | null = null): Vod | null {
    const r = this.db
      .prepare("UPDATE vods SET status = ?, error = ?, updated_at = ? WHERE id = ? RETURNING *")
      .get(status, error, nowIso(), id) as VodRow | undefined;
    return r ? mapVod(r) : null;
  }

  delete(id: string): boolean {
    return this.db.prepare("DELETE FROM vods WHERE id = ?").run(id).changes > 0;
  }

  // ── assets ──
  replaceAsset(
    vodId: string,
    kind: VodAssetKind,
    path: string,
    sizeBytes: number | null,
    meta: Record<string, unknown> = {},
  ): VodAsset {
    this.db.prepare("DELETE FROM vod_assets WHERE vod_id = ? AND kind = ?").run(vodId, kind);
    return this.addAsset(vodId, kind, path, sizeBytes, meta);
  }

  addAsset(vodId: string, kind: VodAssetKind, path: string, sizeBytes: number | null, meta: Record<string, unknown> = {}): VodAsset {
    const asset: VodAsset = { id: newId(), vodId, kind, path, sizeBytes, meta, createdAt: nowIso() };
    this.db
      .prepare(
        "INSERT INTO vod_assets (id, vod_id, kind, path, size_bytes, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(asset.id, vodId, kind, path, sizeBytes, toJson(meta), asset.createdAt);
    return asset;
  }

  listAssets(vodId: string): VodAsset[] {
    const rows = this.db.prepare("SELECT * FROM vod_assets WHERE vod_id = ? ORDER BY created_at").all(vodId) as {
      id: string;
      vod_id: string;
      kind: VodAssetKind;
      path: string;
      size_bytes: number | null;
      meta_json: string;
      created_at: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      vodId: r.vod_id,
      kind: r.kind,
      path: r.path,
      sizeBytes: r.size_bytes,
      meta: parseJson(r.meta_json, {}),
      createdAt: r.created_at,
    }));
  }
}

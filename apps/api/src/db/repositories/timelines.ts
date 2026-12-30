import {
  VodTimelineSchema,
  type HypeHeatPoint,
  type SilenceInterval,
  type VodTimeline,
} from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { nowIso, parseJson, toJson } from "./util.js";

interface TimelineRow {
  vod_id: string;
  duration_sec: number;
  waveform_json: string;
  heatmap_json: string;
  silences_json: string;
  chat_count: number;
  segment_count: number;
  updated_at: string;
}

const mapRow = (r: TimelineRow): VodTimeline =>
  VodTimelineSchema.parse({
    vodId: r.vod_id,
    durationSec: r.duration_sec,
    waveform: parseJson<number[]>(r.waveform_json, []),
    heatmap: parseJson<HypeHeatPoint[]>(r.heatmap_json, []),
    silences: parseJson<SilenceInterval[]>(r.silences_json, []),
    chatCount: r.chat_count,
    segmentCount: r.segment_count,
    updatedAt: r.updated_at,
  });

export class TimelineRepository {
  constructor(private readonly db: Database) {}

  getByVodId(vodId: string): VodTimeline | null {
    const r = this.db.prepare("SELECT * FROM vod_timelines WHERE vod_id = ?").get(vodId) as TimelineRow | undefined;
    return r ? mapRow(r) : null;
  }

  upsert(input: Omit<VodTimeline, "updatedAt">): VodTimeline {
    const ts = nowIso();
    const row = this.db
      .prepare(
        `INSERT INTO vod_timelines (
          vod_id, duration_sec, waveform_json, heatmap_json, silences_json, chat_count, segment_count, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(vod_id) DO UPDATE SET
          duration_sec = excluded.duration_sec,
          waveform_json = excluded.waveform_json,
          heatmap_json = excluded.heatmap_json,
          silences_json = excluded.silences_json,
          chat_count = excluded.chat_count,
          segment_count = excluded.segment_count,
          updated_at = excluded.updated_at
        RETURNING *`,
      )
      .get(
        input.vodId,
        input.durationSec,
        toJson(input.waveform),
        toJson(input.heatmap),
        toJson(input.silences),
        input.chatCount,
        input.segmentCount,
        ts,
      ) as TimelineRow;
    return mapRow(row);
  }
}

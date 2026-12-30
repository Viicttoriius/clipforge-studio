import { TranscriptSegmentSchema, type TranscriptSegment, type TranscriptWord } from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { parseJson, toJson } from "./util.js";

interface SegmentRow {
  id: number;
  vod_id: string;
  start_sec: number;
  end_sec: number;
  text: string;
  words_json: string;
  speaker: string | null;
}

const mapSegment = (r: SegmentRow): TranscriptSegment =>
  TranscriptSegmentSchema.parse({
    id: r.id,
    vodId: r.vod_id,
    startSec: r.start_sec,
    endSec: r.end_sec,
    text: r.text,
    words: parseJson<TranscriptWord[]>(r.words_json, []),
    speaker: r.speaker,
  });

export interface TranscriptSegmentInsert {
  startSec: number;
  endSec: number;
  text: string;
  words?: TranscriptWord[];
  speaker?: string | null;
}

export class TranscriptRepository {
  constructor(private readonly db: Database) {}

  replaceForVod(vodId: string, segments: readonly TranscriptSegmentInsert[]): number {
    const del = this.db.prepare("DELETE FROM transcript_segments WHERE vod_id = ?");
    const ins = this.db.prepare(
      `INSERT INTO transcript_segments (vod_id, start_sec, end_sec, text, words_json, speaker)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    this.db.transaction(() => {
      del.run(vodId);
      for (const s of segments) {
        if (!s.text.trim()) continue;
        ins.run(
          vodId,
          s.startSec,
          Math.max(s.startSec, s.endSec),
          s.text.trim(),
          toJson(s.words ?? []),
          s.speaker ?? null,
        );
      }
    })();
    return segments.length;
  }

  listByVod(vodId: string): TranscriptSegment[] {
    const rows = this.db
      .prepare("SELECT * FROM transcript_segments WHERE vod_id = ? ORDER BY start_sec ASC")
      .all(vodId) as SegmentRow[];
    return rows.map(mapSegment);
  }

  listInRange(vodId: string, startSec: number, endSec: number): TranscriptSegment[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM transcript_segments
         WHERE vod_id = ? AND end_sec >= ? AND start_sec <= ?
         ORDER BY start_sec ASC`,
      )
      .all(vodId, startSec, endSec) as SegmentRow[];
    return rows.map(mapSegment);
  }

  formatRangeAsText(vodId: string, startSec: number, endSec: number): string {
    const segs = this.listInRange(vodId, startSec, endSec);
    return segs.map((s) => `[${s.startSec.toFixed(1)}s] ${s.text}`).join("\n");
  }
}

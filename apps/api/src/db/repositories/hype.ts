import { HYPE_CONTEXT_PADDING_SEC, HypeWindowSchema, type HypeSignals, type HypeWindow } from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { fromBool, newId, nowIso, parseJson, toBool, toJson } from "./util.js";

interface HypeRow {
  id: string;
  vod_id: string;
  start_sec: number;
  end_sec: number;
  score: number;
  signals_json: string;
  context_start_sec: number;
  context_end_sec: number;
  sent_to_ai: number;
  created_at: string;
}

const mapRow = (r: HypeRow): HypeWindow =>
  HypeWindowSchema.parse({
    id: r.id,
    vodId: r.vod_id,
    startSec: r.start_sec,
    endSec: r.end_sec,
    score: r.score,
    signals: parseJson(r.signals_json, {
      chatVelocity: 0,
      emoteDensity: 0,
      audioRms: 0,
      keywords: 0,
      matchedKeywords: [],
    }),
    contextStartSec: r.context_start_sec,
    contextEndSec: r.context_end_sec,
    sentToAi: toBool(r.sent_to_ai),
    createdAt: r.created_at,
  });

export interface HypeWindowInsert {
  vodId: string;
  startSec: number;
  endSec: number;
  score: number;
  signals: HypeSignals;
  vodDurationSec?: number | null;
}

export class HypeWindowRepository {
  constructor(private readonly db: Database) {}

  listByVod(vodId: string): HypeWindow[] {
    const rows = this.db
      .prepare("SELECT * FROM hype_windows WHERE vod_id = ? ORDER BY score DESC, start_sec ASC")
      .all(vodId) as HypeRow[];
    return rows.map(mapRow);
  }

  replaceForVod(vodId: string, windows: HypeWindowInsert[]): HypeWindow[] {
    const ts = nowIso();
    const del = this.db.prepare("DELETE FROM hype_windows WHERE vod_id = ?");
    const ins = this.db.prepare(
      `INSERT INTO hype_windows (id, vod_id, start_sec, end_sec, score, signals_json, context_start_sec, context_end_sec, sent_to_ai, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    );
    const created: HypeWindow[] = [];
    this.db.transaction(() => {
      del.run(vodId);
      for (const w of windows) {
        const id = newId();
        const contextStartSec = Math.max(0, w.startSec - HYPE_CONTEXT_PADDING_SEC);
        const contextEndSec =
          w.vodDurationSec && w.vodDurationSec > 0
            ? Math.min(w.vodDurationSec, w.endSec + HYPE_CONTEXT_PADDING_SEC)
            : w.endSec + HYPE_CONTEXT_PADDING_SEC;
        ins.run(id, vodId, w.startSec, w.endSec, w.score, toJson(w.signals), contextStartSec, contextEndSec, ts);
        created.push(
          HypeWindowSchema.parse({
            id,
            vodId,
            startSec: w.startSec,
            endSec: w.endSec,
            score: w.score,
            signals: w.signals,
            contextStartSec,
            contextEndSec,
            sentToAi: false,
            createdAt: ts,
          }),
        );
      }
    })();
    return created;
  }

  markSentToAi(ids: string[], sent = true): void {
    if (ids.length === 0) return;
    const stmt = this.db.prepare("UPDATE hype_windows SET sent_to_ai = ? WHERE id = ?");
    const flag = fromBool(sent);
    this.db.transaction(() => {
      for (const id of ids) stmt.run(flag, id);
    })();
  }
}

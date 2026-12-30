import { HealthReportSchema, type HealthReport } from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { nowIso, parseJson, toJson } from "./util.js";

export class HealthSnapshotRepository {
  constructor(private readonly db: Database) {}

  save(report: HealthReport): void {
    this.db
      .prepare("INSERT INTO health_snapshots (overall, report_json, created_at) VALUES (?, ?, ?)")
      .run(report.overall, toJson(report), nowIso());
    // Mantenemos solo los últimos 50 snapshots para no inflar la BD local.
    this.db
      .prepare(
        "DELETE FROM health_snapshots WHERE id NOT IN (SELECT id FROM health_snapshots ORDER BY id DESC LIMIT 50)",
      )
      .run();
  }

  getLatest(): HealthReport | null {
    const r = this.db
      .prepare("SELECT report_json FROM health_snapshots ORDER BY id DESC LIMIT 1")
      .get() as { report_json: string } | undefined;
    if (!r) return null;
    const parsed = HealthReportSchema.safeParse(parseJson(r.report_json, null));
    return parsed.success ? parsed.data : null;
  }
}

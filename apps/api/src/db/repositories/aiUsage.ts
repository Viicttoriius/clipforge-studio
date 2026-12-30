import {
  AIUsageLogSchema,
  AIUsageSummarySchema,
  type AIProviderId,
  type AITask,
  type AIUsageLog,
  type AIUsageSummary,
} from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { fromBool, nowIso, toBool } from "./util.js";

export interface RecordAIUsageInput {
  requestId: string;
  task: AITask;
  provider: AIProviderId;
  model: string | null;
  attempt: number;
  success: boolean;
  errorKind: string | null;
  error: string | null;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  vodId: string | null;
}

interface UsageRow {
  id: number;
  request_id: string;
  task: string;
  provider: string;
  model: string | null;
  attempt: number;
  success: number;
  error_kind: string | null;
  error: string | null;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  vod_id: string | null;
  created_at: string;
}

export class AIUsageRepository {
  constructor(private readonly db: Database) {}

  record(entry: RecordAIUsageInput): AIUsageLog {
    const ts = nowIso();
    const row = this.db
      .prepare(
        `INSERT INTO ai_usage_logs (
          request_id, task, provider, model, attempt, success, error_kind, error,
          latency_ms, input_tokens, output_tokens, vod_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        entry.requestId,
        entry.task,
        entry.provider,
        entry.model,
        entry.attempt,
        fromBool(entry.success),
        entry.errorKind,
        entry.error,
        Math.max(0, Math.round(entry.latencyMs)),
        entry.inputTokens,
        entry.outputTokens,
        entry.vodId,
        ts,
      ) as UsageRow;
    return this.mapRow(row);
  }

  listRecent(limit = 100): AIUsageLog[] {
    const rows = this.db
      .prepare("SELECT * FROM ai_usage_logs ORDER BY id DESC LIMIT ?")
      .all(limit) as UsageRow[];
    return rows.map((r) => this.mapRow(r));
  }

  summarize(sinceHours = 24): AIUsageSummary[] {
    const since = new Date(Date.now() - sinceHours * 3600_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT
          provider,
          COUNT(*) AS calls,
          SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS successes,
          SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failures,
          COALESCE(AVG(latency_ms), 0) AS avg_latency_ms,
          COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens
         FROM ai_usage_logs
         WHERE created_at >= ?
         GROUP BY provider`,
      )
      .all(since) as {
      provider: string;
      calls: number;
      successes: number;
      failures: number;
      avg_latency_ms: number;
      input_tokens: number;
      output_tokens: number;
    }[];
    return rows.map((r) =>
      AIUsageSummarySchema.parse({
        provider: r.provider,
        calls: r.calls,
        successes: r.successes,
        failures: r.failures,
        avgLatencyMs: Math.round(r.avg_latency_ms),
        inputTokens: r.input_tokens,
        outputTokens: r.output_tokens,
      }),
    );
  }

  private mapRow(r: UsageRow): AIUsageLog {
    return AIUsageLogSchema.parse({
      id: r.id,
      requestId: r.request_id,
      task: r.task,
      provider: r.provider,
      model: r.model,
      attempt: r.attempt,
      success: toBool(r.success),
      errorKind: r.error_kind,
      error: r.error,
      latencyMs: r.latency_ms,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      vodId: r.vod_id,
      createdAt: r.created_at,
    });
  }
}

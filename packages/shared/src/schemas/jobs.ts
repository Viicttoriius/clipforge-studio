import { z } from "zod";
import { IdSchema, IsoDateSchema } from "./common.js";
import { HealthReportSchema } from "./health.js";
import { VodSchema } from "./vod.js";

export const JobTypeSchema = z.enum([
  "ingest_audio",
  "ingest_chat",
  "transcribe",
  "analyze_hype",
  "ai_moments",
  "render_segment",
  "render_vertical",
  "build_chapters",
  "extract_thumbnails",
  "publish",
  "sync_twitch",
  "sync_kick",
  "scan_local",
  "install_tool",
  "ollama_pull",
]);
export type JobType = z.infer<typeof JobTypeSchema>;

export const JobStatusSchema = z.enum(["queued", "running", "succeeded", "failed", "cancelled"]);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const JobSchema = z.object({
  id: IdSchema,
  type: JobTypeSchema,
  vodId: IdSchema.nullable(),
  status: JobStatusSchema,
  /** 0..1 */
  progress: z.number().min(0).max(1),
  message: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  result: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  createdAt: IsoDateSchema,
  startedAt: IsoDateSchema.nullable(),
  finishedAt: IsoDateSchema.nullable(),
});
export type Job = z.infer<typeof JobSchema>;

/** Eventos emitidos por WebSocket (/ws) al frontend. */
export const ServerEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), serverVersion: z.string(), at: IsoDateSchema }),
  z.object({ type: z.literal("job.updated"), job: JobSchema }),
  z.object({ type: z.literal("vod.upserted"), vod: VodSchema }),
  z.object({ type: z.literal("vod.deleted"), vodId: IdSchema }),
  z.object({ type: z.literal("health.updated"), report: HealthReportSchema }),
  z.object({
    type: z.literal("ai.call"),
    requestId: IdSchema,
    task: z.string(),
    provider: z.string(),
    ok: z.boolean(),
    latencyMs: z.number(),
  }),
  z.object({ type: z.literal("log"), level: z.enum(["info", "warn", "error"]), message: z.string(), at: IsoDateSchema }),
]);
export type ServerEvent = z.infer<typeof ServerEventSchema>;

import { z } from "zod";
import { IsoDateSchema } from "./common.js";

export const HealthToolIdSchema = z.enum([
  "ffmpeg",
  "ffprobe",
  "nvenc",
  "yt_dlp",
  "twitch_downloader",
  "agy",
  "copilot",
  "ollama",
  "media_worker",
]);
export type HealthToolId = z.infer<typeof HealthToolIdSchema>;

export const HealthStatusSchema = z.enum(["ok", "degraded", "missing", "unauthenticated", "error"]);
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const HealthCheckResultSchema = z.object({
  id: HealthToolIdSchema,
  label: z.string(),
  status: HealthStatusSchema,
  /** ¿Es imprescindible para el pipeline básico? */
  required: z.boolean(),
  version: z.string().nullable(),
  detail: z.string().nullable(),
  /** Instrucción accionable para instalar/autenticar. */
  fix: z.string().nullable(),
  latencyMs: z.number().int().nonnegative(),
  meta: z.record(z.string(), z.unknown()).default({}),
});
export type HealthCheckResult = z.infer<typeof HealthCheckResultSchema>;

export const HealthReportSchema = z.object({
  overall: HealthStatusSchema,
  checkedAt: IsoDateSchema,
  platform: z.string(),
  dataDir: z.string(),
  checks: z.array(HealthCheckResultSchema),
});
export type HealthReport = z.infer<typeof HealthReportSchema>;

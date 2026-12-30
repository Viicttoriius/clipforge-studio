import { z } from "zod";
import { IdSchema, IsoDateSchema, PublishTargetSchema, SecondsSchema } from "./common.js";
import { ChatMessageSchema } from "./vod.js";

// ───────────────────────────── Proveedores y tareas ─────────────────────────────

export const AIProviderIdSchema = z.enum(["copilot", "antigravity", "ollama"]);
export type AIProviderId = z.infer<typeof AIProviderIdSchema>;

export const AITaskSchema = z.enum([
  "moment_detection", // ¿qué ventanas de hype son clips reales? (texto)
  "chapter_structuring", // capítulos/timestamps para VOD largo (texto)
  "metadata_generation", // títulos, descripciones, hashtags (texto)
  "visual_frame_analysis", // análisis multimodal de fotogramas
  "thumbnail_selection", // elegir mejor miniatura de 5 candidatos (multimodal)
  "silent_clip_analysis", // clips sin voz: entender qué pasa visualmente
  "subtitle_cleanup", // limpieza masiva de subtítulos (local preferente)
]);
export type AITask = z.infer<typeof AITaskSchema>;

/** Tareas que requieren capacidad de visión. */
export const VISION_TASKS: readonly AITask[] = ["visual_frame_analysis", "thumbnail_selection", "silent_clip_analysis"];

export const AIRoutingModeSchema = z.enum([
  "hybrid", // política por tarea con fallback (por defecto)
  "local_only", // solo Ollama: cero llamadas a la nube
  "cloud_preferred", // suscripciones primero, Ollama al final
]);
export type AIRoutingMode = z.infer<typeof AIRoutingModeSchema>;

export const AIRoutingPolicySchema = z.record(AITaskSchema, z.array(AIProviderIdSchema).min(1));
export type AIRoutingPolicy = z.infer<typeof AIRoutingPolicySchema>;

export const DEFAULT_ROUTING_POLICY: AIRoutingPolicy = {
  moment_detection: ["copilot", "antigravity", "ollama"],
  chapter_structuring: ["copilot", "antigravity", "ollama"],
  metadata_generation: ["copilot", "antigravity", "ollama"],
  visual_frame_analysis: ["antigravity", "copilot", "ollama"],
  thumbnail_selection: ["antigravity", "copilot", "ollama"],
  silent_clip_analysis: ["antigravity", "copilot", "ollama"],
  subtitle_cleanup: ["ollama", "copilot", "antigravity"],
};

export const AIProviderSettingsSchema = z.object({
  mode: AIRoutingModeSchema.default("hybrid"),
  policy: AIRoutingPolicySchema.default(DEFAULT_ROUTING_POLICY),
  copilot: z
    .object({
      enabled: z.boolean().default(true),
      /** null → modelo por defecto de la cuenta Copilot */
      model: z.string().nullable().default(null),
      visionModel: z.string().nullable().default(null),
    })
    .default({ enabled: true, model: null, visionModel: null }),
  antigravity: z
    .object({
      enabled: z.boolean().default(true),
      model: z.string().nullable().default(null),
      effort: z.enum(["low", "medium", "high", "xhigh", "max"]).nullable().default("low"),
      /** Por debajo de este % restante de cuota se salta el proveedor. */
      minQuotaPercent: z.number().min(0).max(100).default(10),
    })
    .default({ enabled: true, model: null, effort: "low", minQuotaPercent: 10 }),
  ollama: z
    .object({
      enabled: z.boolean().default(true),
      baseUrl: z.url().default("http://127.0.0.1:11434"),
      model: z.string().default("qwen3:8b"),
      visionModel: z.string().default("qwen2.5vl:7b"),
    })
    .default({ enabled: true, baseUrl: "http://127.0.0.1:11434", model: "qwen3:8b", visionModel: "qwen2.5vl:7b" }),
  /** Reintentos por proveedor si el JSON no valida (máx. 2 según reglas de ingeniería). */
  maxValidationRetries: z.number().int().min(0).max(2).default(2),
  timeoutMs: z.number().int().min(5_000).max(600_000).default(120_000),
});
export type AIProviderSettings = z.infer<typeof AIProviderSettingsSchema>;

// ───────────────────────────── Entradas por tarea ─────────────────────────────

export const CandidateWindowInputSchema = z.object({
  windowId: IdSchema,
  startSec: SecondsSchema,
  endSec: SecondsSchema,
  contextStartSec: SecondsSchema,
  contextEndSec: SecondsSchema,
  hypeScore: z.number().min(0).max(100),
  transcript: z.string().max(20_000),
  chatSample: z.array(ChatMessageSchema).max(200).default([]),
});

const FramePathsSchema = z.array(z.string().min(1)).min(1).max(10);

const AIRequestBase = {
  requestId: IdSchema.optional(),
  vodId: IdSchema.optional(),
  /** Fuerza un proveedor concreto (se sigue aplicando fallback si falla, salvo strictProvider). */
  preferredProvider: AIProviderIdSchema.optional(),
  strictProvider: z.boolean().default(false),
  language: z.string().min(2).max(10).default("es"),
};

export const AIRequestSchema = z.discriminatedUnion("task", [
  z.object({
    ...AIRequestBase,
    task: z.literal("moment_detection"),
    input: z.object({
      vodTitle: z.string(),
      game: z.string().nullable(),
      windows: z.array(CandidateWindowInputSchema).min(1).max(25),
    }),
  }),
  z.object({
    ...AIRequestBase,
    task: z.literal("chapter_structuring"),
    input: z.object({
      vodTitle: z.string(),
      game: z.string().nullable(),
      durationSec: SecondsSchema,
      /** Resumen de transcripción muestreado (cada N segundos). */
      outline: z.array(z.object({ atSec: SecondsSchema, text: z.string().max(2_000) })).min(1).max(600),
    }),
  }),
  z.object({
    ...AIRequestBase,
    task: z.literal("metadata_generation"),
    input: z.object({
      clipKind: z.enum(["short", "chapter", "teaser", "highlight", "long_video"]),
      game: z.string().nullable(),
      channel: z.string(),
      transcript: z.string().max(20_000),
      targets: z.array(PublishTargetSchema).min(1),
    }),
  }),
  z.object({
    ...AIRequestBase,
    task: z.literal("visual_frame_analysis"),
    input: z.object({ framePaths: FramePathsSchema, question: z.string().max(2_000).optional() }),
  }),
  z.object({
    ...AIRequestBase,
    task: z.literal("thumbnail_selection"),
    input: z.object({ framePaths: FramePathsSchema, vodTitle: z.string(), game: z.string().nullable() }),
  }),
  z.object({
    ...AIRequestBase,
    task: z.literal("silent_clip_analysis"),
    input: z.object({ framePaths: FramePathsSchema, startSec: SecondsSchema, endSec: SecondsSchema }),
  }),
  z.object({
    ...AIRequestBase,
    task: z.literal("subtitle_cleanup"),
    input: z.object({
      lines: z.array(z.object({ idx: z.number().int().nonnegative(), text: z.string().max(500) })).min(1).max(400),
    }),
  }),
]);
export type AIRequest = z.input<typeof AIRequestSchema>;
export type AIRequestParsed = z.infer<typeof AIRequestSchema>;

// ───────────────────────────── Salidas por tarea (validación estricta) ─────────────────────────────

export const MomentDetectionOutputSchema = z.object({
  moments: z
    .array(
      z.object({
        windowId: z.string().min(1),
        isClipWorthy: z.boolean(),
        score: z.number().min(0).max(100),
        startSec: SecondsSchema,
        endSec: SecondsSchema,
        kind: z.enum(["short", "highlight", "teaser"]),
        title: z.string().min(1).max(100),
        rationale: z.string().max(600),
      }),
    )
    .max(25),
});

export const ChapterStructuringOutputSchema = z.object({
  chapters: z
    .array(z.object({ atSec: SecondsSchema, title: z.string().min(1).max(100) }))
    .min(1)
    .max(100),
  teaserSuggestionSec: SecondsSchema.nullable(),
});

export const MetadataGenerationOutputSchema = z.object({
  title: z.string().min(1).max(100),
  description: z.string().max(5_000),
  hashtags: z.array(z.string().regex(/^#?[\p{L}\p{N}_]+$/u).max(60)).max(30),
  alternativeTitles: z.array(z.string().max(100)).max(5).default([]),
});

export const VisualFrameAnalysisOutputSchema = z.object({
  frames: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        description: z.string().max(600),
        isBrbOrPause: z.boolean(),
        hasFacecam: z.boolean(),
        excitement: z.number().min(0).max(100),
      }),
    )
    .min(1),
  summary: z.string().max(1_000),
});

export const ThumbnailSelectionOutputSchema = z.object({
  bestIndex: z.number().int().nonnegative(),
  ranking: z
    .array(z.object({ index: z.number().int().nonnegative(), score: z.number().min(0).max(100), reason: z.string().max(300) }))
    .min(1),
  suggestedOverlayText: z.string().max(40).nullable(),
});

export const SilentClipAnalysisOutputSchema = z.object({
  whatHappens: z.string().max(1_000),
  isClipWorthy: z.boolean(),
  score: z.number().min(0).max(100),
  suggestedTitle: z.string().max(100),
});

export const SubtitleCleanupOutputSchema = z.object({
  lines: z.array(z.object({ idx: z.number().int().nonnegative(), text: z.string().max(500) })).min(1),
});

export const AI_TASK_OUTPUT_SCHEMAS = {
  moment_detection: MomentDetectionOutputSchema,
  chapter_structuring: ChapterStructuringOutputSchema,
  metadata_generation: MetadataGenerationOutputSchema,
  visual_frame_analysis: VisualFrameAnalysisOutputSchema,
  thumbnail_selection: ThumbnailSelectionOutputSchema,
  silent_clip_analysis: SilentClipAnalysisOutputSchema,
  subtitle_cleanup: SubtitleCleanupOutputSchema,
} as const satisfies Record<AITask, z.ZodType>;

export type AITaskOutput<T extends AITask> = z.infer<(typeof AI_TASK_OUTPUT_SCHEMAS)[T]>;

export const AIAttemptSchema = z.object({
  provider: AIProviderIdSchema,
  model: z.string().nullable(),
  attempt: z.number().int().min(1),
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  error: z.string().nullable(),
  errorKind: z.enum(["unavailable", "quota", "timeout", "invalid_json", "schema_mismatch", "provider_error"]).nullable(),
});
export type AIAttempt = z.infer<typeof AIAttemptSchema>;

export const AIResponseSchema = z.object({
  requestId: IdSchema,
  task: AITaskSchema,
  provider: AIProviderIdSchema,
  model: z.string().nullable(),
  data: z.unknown(),
  latencyMs: z.number().int().nonnegative(),
  usage: z
    .object({ inputTokens: z.number().int().nonnegative().nullable(), outputTokens: z.number().int().nonnegative().nullable() })
    .nullable(),
  attempts: z.array(AIAttemptSchema),
});
export type AIResponse<T = unknown> = Omit<z.infer<typeof AIResponseSchema>, "data"> & { data: T };

// ───────────────────────────── Logs de uso ─────────────────────────────

export const AIUsageLogSchema = z.object({
  id: z.number().int(),
  requestId: IdSchema,
  task: AITaskSchema,
  provider: AIProviderIdSchema,
  model: z.string().nullable(),
  attempt: z.number().int().min(1),
  success: z.boolean(),
  errorKind: z.string().nullable(),
  error: z.string().nullable(),
  latencyMs: z.number().int().nonnegative(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  vodId: IdSchema.nullable(),
  createdAt: IsoDateSchema,
});
export type AIUsageLog = z.infer<typeof AIUsageLogSchema>;

export const AIUsageSummarySchema = z.object({
  provider: AIProviderIdSchema,
  calls: z.number().int(),
  successes: z.number().int(),
  failures: z.number().int(),
  avgLatencyMs: z.number(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
});
export type AIUsageSummary = z.infer<typeof AIUsageSummarySchema>;

import { z } from "zod";
import { IdSchema, IsoDateSchema, SecondsSchema } from "./common.js";
import { AIProviderIdSchema } from "./ai.js";
import { SubtitleStyleSchema } from "./template.js";

export const ClipKindSchema = z.enum(["short", "chapter", "teaser", "highlight"]);
export type ClipKind = z.infer<typeof ClipKindSchema>;

export const ClipStatusSchema = z.enum([
  "candidate", // propuesto por hype + IA
  "approved", // aprobado en el Estudio de Revisión
  "rejected",
  "rendering",
  "rendered",
  "scheduled",
  "published",
  "failed",
]);
export type ClipStatus = z.infer<typeof ClipStatusSchema>;

export const SubtitleWordSchema = z.object({
  start: SecondsSchema,
  end: SecondsSchema,
  word: z.string(),
  confidence: z.number().min(0).max(1).optional(),
});
export type SubtitleWord = z.infer<typeof SubtitleWordSchema>;

export const ClipCandidateSchema = z.object({
  id: IdSchema,
  vodId: IdSchema,
  hypeWindowId: IdSchema.nullable(),
  kind: ClipKindSchema,
  startSec: SecondsSchema,
  endSec: SecondsSchema,
  title: z.string().max(200),
  description: z.string().max(5000),
  hashtags: z.array(z.string().max(60)).max(30),
  /** Puntuación de la IA 0..100 (independiente del hype score). */
  aiScore: z.number().min(0).max(100).nullable(),
  aiProvider: AIProviderIdSchema.nullable(),
  aiRationale: z.string().nullable(),
  templateId: IdSchema.nullable(),
  /** Palabras editadas manualmente en el Review Studio (null = usar transcripción original del rango). */
  wordsOverride: z.array(SubtitleWordSchema).nullable().default(null),
  subtitleAssPath: z.string().nullable(),
  renderPath: z.string().nullable(),
  status: ClipStatusSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type ClipCandidate = z.infer<typeof ClipCandidateSchema>;

/** Ajuste rápido de trim en el Estudio de Revisión (-2s / +2s). */
export const ClipTrimSchema = z.object({
  startDeltaSec: z.number().min(-30).max(30).default(0),
  endDeltaSec: z.number().min(-30).max(30).default(0),
});
export type ClipTrim = z.infer<typeof ClipTrimSchema>;

export const ClipUpdateSchema = ClipCandidateSchema.pick({
  title: true,
  description: true,
  hashtags: true,
  templateId: true,
  wordsOverride: true,
  status: true,
  startSec: true,
  endSec: true,
}).partial();
export type ClipUpdate = z.infer<typeof ClipUpdateSchema>;

/** Proyecto de Capítulo Largo 16:9 para YouTube (corte BRB/silencios + auto-teaser + capítulos + 5 miniaturas). */
export const LongformThumbnailCandidateSchema = z.object({
  index: z.number().int().nonnegative(),
  atSec: SecondsSchema,
  path: z.string(),
  score: z.number().min(0).max(100),
  reason: z.string(),
});
export type LongformThumbnailCandidate = z.infer<typeof LongformThumbnailCandidateSchema>;

export const LongformChapterSchema = z.object({
  atSec: SecondsSchema,
  title: z.string().min(1).max(120),
});
export type LongformChapter = z.infer<typeof LongformChapterSchema>;

export const LongformIntervalSchema = z.object({
  startSec: SecondsSchema,
  endSec: SecondsSchema,
  kind: z.enum(["teaser", "content"]),
});
export type LongformInterval = z.infer<typeof LongformIntervalSchema>;

export const VodLongformProjectSchema = z.object({
  vodId: IdSchema,
  teaser: z
    .object({
      startSec: SecondsSchema,
      endSec: SecondsSchema,
      hypeScore: z.number().min(0).max(100),
    })
    .nullable(),
  keepIntervals: z.array(LongformIntervalSchema),
  chapters: z.array(LongformChapterSchema),
  thumbnails: z.array(LongformThumbnailCandidateSchema),
  selectedThumbnailIdx: z.number().int().nonnegative(),
  suggestedOverlayText: z.string().nullable(),
  originalDurationSec: SecondsSchema,
  finalDurationSec: SecondsSchema,
  savedSilenceSec: SecondsSchema,
  renderPath: z.string().nullable(),
  encoderUsed: z.string().nullable(),
  status: z.enum(["planned", "rendering", "rendered", "failed"]),
  error: z.string().nullable(),
  updatedAt: IsoDateSchema,
});
export type VodLongformProject = z.infer<typeof VodLongformProjectSchema>;

export const RenderVerticalRequestSchema = z.object({
  templateId: IdSchema.optional(),
  burnSubtitles: z.boolean().default(true),
  subtitleStyleOverride: SubtitleStyleSchema.partial().optional(),
});
export type RenderVerticalRequest = z.input<typeof RenderVerticalRequestSchema>;

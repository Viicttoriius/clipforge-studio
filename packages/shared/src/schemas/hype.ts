import { z } from "zod";
import { IdSchema, IsoDateSchema, SecondsSchema } from "./common.js";

/** Pesos de la fórmula del Hype Score (configurables por canal/juego en settings). */
export const HypeWeightsSchema = z.object({
  chatVelocity: z.number().min(0).max(1).default(0.35),
  emoteDensity: z.number().min(0).max(1).default(0.15),
  audioRms: z.number().min(0).max(1).default(0.3),
  keywords: z.number().min(0).max(1).default(0.2),
});
export type HypeWeights = z.infer<typeof HypeWeightsSchema>;

export const HypeSignalsSchema = z.object({
  /** mensajes/seg normalizado 0..1 respecto al baseline del VOD */
  chatVelocity: z.number().min(0).max(1),
  emoteDensity: z.number().min(0).max(1),
  /** energía vocal RMS normalizada 0..1 (z-score recortado) */
  audioRms: z.number().min(0).max(1),
  /** coincidencias de palabras clave/risas/gritos en transcripción 0..1 */
  keywords: z.number().min(0).max(1),
  matchedKeywords: z.array(z.string()).default([]),
  peakAtSec: SecondsSchema.optional(),
});
export type HypeSignals = z.infer<typeof HypeSignalsSchema>;

export const HypeWindowSchema = z.object({
  id: IdSchema,
  vodId: IdSchema,
  startSec: SecondsSchema,
  endSec: SecondsSchema,
  /** score combinado 0..100 */
  score: z.number().min(0).max(100),
  signals: HypeSignalsSchema,
  /** contexto ±45s enviado a la IA */
  contextStartSec: SecondsSchema,
  contextEndSec: SecondsSchema,
  sentToAi: z.boolean(),
  createdAt: IsoDateSchema,
});
export type HypeWindow = z.infer<typeof HypeWindowSchema>;

/** Punto del mapa de calor para el timeline (muestreo uniforme). */
export const HypeHeatPointSchema = z.object({
  t: SecondsSchema,
  score: z.number().min(0).max(100),
});
export type HypeHeatPoint = z.infer<typeof HypeHeatPointSchema>;

export const SilenceIntervalSchema = z.object({
  startSec: SecondsSchema,
  endSec: SecondsSchema,
  durationSec: SecondsSchema,
});
export type SilenceInterval = z.infer<typeof SilenceIntervalSchema>;

export const TranscriptWordSchema = z.object({
  start: SecondsSchema,
  end: SecondsSchema,
  word: z.string(),
  confidence: z.number().min(0).max(1).optional(),
});
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;

export const TranscriptSegmentSchema = z.object({
  id: z.number().int().optional(),
  vodId: IdSchema,
  startSec: SecondsSchema,
  endSec: SecondsSchema,
  text: z.string(),
  words: z.array(TranscriptWordSchema).default([]),
  speaker: z.string().nullable().default(null),
});
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;

export const VodTimelineSchema = z.object({
  vodId: IdSchema,
  durationSec: SecondsSchema,
  /** Picos de amplitud normalizados 0..1 (típicamente 800 muestras). */
  waveform: z.array(z.number().min(0).max(1)),
  /** Curva temporal del Hype Score 0..100 para el mapa de calor NLE. */
  heatmap: z.array(HypeHeatPointSchema),
  /** Silencios / pausas BRB >= 4s detectados con SciPy. */
  silences: z.array(SilenceIntervalSchema),
  chatCount: z.number().int().nonnegative(),
  segmentCount: z.number().int().nonnegative(),
  updatedAt: IsoDateSchema,
});
export type VodTimeline = z.infer<typeof VodTimelineSchema>;

export const LiveChatSessionSchema = z.object({
  sessionId: z.string(),
  platform: z.enum(["twitch", "kick"]),
  channel: z.string(),
  outputPath: z.string(),
  startedEpoch: z.number(),
  messagesCaptured: z.number().int().nonnegative(),
  elapsedSec: z.number().nonnegative().optional(),
});
export type LiveChatSession = z.infer<typeof LiveChatSessionSchema>;

export const HYPE_CONTEXT_PADDING_SEC = 45;

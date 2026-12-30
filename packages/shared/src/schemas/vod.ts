import { z } from "zod";
import { IdSchema, IsoDateSchema, PlatformSourceSchema, SecondsSchema } from "./common.js";

/**
 * Estado del pipeline de un VOD. Refleja la ingesta en 2 fases:
 *  - fase 1: solo audio comprimido + chat JSONL (nunca el vídeo completo)
 *  - fase 2: descarga/recorte únicamente de segmentos candidatos/aprobados
 */
export const VodPipelineStatusSchema = z.enum([
  "discovered", // listado desde la plataforma o carpeta local
  "queued",
  "ingesting_audio", // fase 1: audio + chat
  "transcribing",
  "analyzing", // hype score multiseñal
  "ai_review", // IA sobre ventanas candidatas
  "awaiting_review", // listo para Estudio de Revisión
  "rendering", // fase 2: recorte y render de segmentos
  "ready",
  "published",
  "failed",
  "archived",
]);
export type VodPipelineStatus = z.infer<typeof VodPipelineStatusSchema>;

export const VodSchema = z.object({
  id: IdSchema,
  platform: PlatformSourceSchema,
  /** ID en la plataforma (Twitch video id, Kick uuid) o hash del fichero local. */
  externalId: z.string().min(1),
  channel: z.string().min(1),
  title: z.string(),
  game: z.string().nullable(),
  durationSec: SecondsSchema.nullable(),
  recordedAt: IsoDateSchema.nullable(),
  thumbnailUrl: z.string().nullable(),
  /** URL pública del VOD (null para grabaciones locales). */
  vodUrl: z.url().nullable(),
  /** Ruta local (grabación OBS) — relativa a la carpeta configurada o absoluta elegida por el usuario. */
  localPath: z.string().nullable(),
  status: VodPipelineStatusSchema,
  error: z.string().nullable(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type Vod = z.infer<typeof VodSchema>;

export const VodCreateSchema = VodSchema.pick({
  platform: true,
  externalId: true,
  channel: true,
  title: true,
  game: true,
  durationSec: true,
  recordedAt: true,
  thumbnailUrl: true,
  vodUrl: true,
  localPath: true,
}).extend({
  status: VodPipelineStatusSchema.default("discovered"),
});
export type VodCreate = z.input<typeof VodCreateSchema>;

export const VodListQuerySchema = z.object({
  platform: PlatformSourceSchema.optional(),
  status: VodPipelineStatusSchema.optional(),
  search: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type VodListQuery = z.infer<typeof VodListQuerySchema>;

export const VodAssetKindSchema = z.enum([
  "audio",
  "chat_jsonl",
  "transcript_json",
  "waveform",
  "segment_video",
  "thumbnail_frame",
  "subtitle_ass",
  "render",
]);
export type VodAssetKind = z.infer<typeof VodAssetKindSchema>;

export const VodAssetSchema = z.object({
  id: IdSchema,
  vodId: IdSchema,
  kind: VodAssetKindSchema,
  path: z.string().min(1),
  sizeBytes: z.number().int().nonnegative().nullable(),
  meta: z.record(z.string(), z.unknown()),
  createdAt: IsoDateSchema,
});
export type VodAsset = z.infer<typeof VodAssetSchema>;

/** Petición para registrar una grabación local de OBS. */
export const RegisterLocalVodSchema = z.object({
  path: z.string().min(1),
  channel: z.string().min(1).default("local"),
  title: z.string().optional(),
  game: z.string().optional(),
  /** Chat JSONL capturado por el listener local (opcional). */
  chatLogPath: z.string().optional(),
});
export type RegisterLocalVod = z.input<typeof RegisterLocalVodSchema>;

export const ScanLocalFolderSchema = z.object({
  folder: z.string().min(1).optional(),
  channel: z.string().min(1).default("local"),
});

export const SyncTwitchSchema = z.object({
  channelLogin: z.string().min(1).max(50).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

export const SyncKickSchema = z.object({
  channelSlug: z.string().min(1).max(60).optional(),
  limit: z.number().int().min(1).max(50).default(15),
});

/** Mensaje de chat normalizado (formato JSONL de ingesta). */
export const ChatMessageSchema = z.object({
  t: SecondsSchema, // offset en segundos desde inicio del VOD
  user: z.string(),
  text: z.string(),
  emotes: z.array(z.string()).default([]),
  badges: z.array(z.string()).default([]),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

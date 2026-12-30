import { z } from "zod";
import { IdSchema, IsoDateSchema } from "./common.js";

/** Rectángulo normalizado 0..1 relativo al frame de origen (16:9) o destino (9:16). */
export const NormRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().gt(0).max(1),
  h: z.number().gt(0).max(1),
});
export type NormRect = z.infer<typeof NormRectSchema>;

export const SceneLayerKindSchema = z.enum(["camera", "gameplay", "hud", "chat", "subtitles", "overlay_image"]);

export const SceneLayerSchema = z.object({
  id: z.string().min(1),
  kind: SceneLayerKindSchema,
  /** Región a recortar del vídeo origen (no aplica a subtitles/overlay_image). */
  source: NormRectSchema.nullable(),
  /** Posición en el lienzo destino 1080x1920. */
  target: NormRectSchema,
  zIndex: z.number().int().min(0).max(100),
  enabled: z.boolean().default(true),
  /** Ruta a imagen de overlay (relativa al directorio de assets de la app). */
  assetPath: z.string().optional(),
  borderRadius: z.number().min(0).max(200).default(0),
});
export type SceneLayer = z.infer<typeof SceneLayerSchema>;

export const SubtitleStyleSchema = z.object({
  fontFamily: z.string().default("Montserrat ExtraBold"),
  fontSize: z.number().int().min(12).max(200).default(84),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#FFFFFF"),
  highlightColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#FFD60A"),
  outlineColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#000000"),
  outlineWidth: z.number().min(0).max(20).default(6),
  /** palabras visibles a la vez en el karaoke palabra-por-palabra */
  wordsPerLine: z.number().int().min(1).max(8).default(3),
  uppercase: z.boolean().default(true),
  /** posición vertical 0 (arriba)..1 (abajo) */
  verticalPosition: z.number().min(0).max(1).default(0.72),
});
export type SubtitleStyle = z.infer<typeof SubtitleStyleSchema>;

export const SceneTemplateLayoutSchema = z.object({
  canvas: z.object({ width: z.literal(1080), height: z.literal(1920) }).default({ width: 1080, height: 1920 }),
  layers: z.array(SceneLayerSchema).min(1),
  subtitles: SubtitleStyleSchema,
  backgroundBlur: z.boolean().default(true),
});
export type SceneTemplateLayout = z.infer<typeof SceneTemplateLayoutSchema>;

export const SceneTemplateSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(100),
  /** Juego al que se asocia (null = genérica). */
  game: z.string().nullable(),
  isDefault: z.boolean(),
  layout: SceneTemplateLayoutSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type SceneTemplate = z.infer<typeof SceneTemplateSchema>;

export const SceneTemplateCreateSchema = SceneTemplateSchema.pick({
  name: true,
  game: true,
  isDefault: true,
  layout: true,
});
export type SceneTemplateCreate = z.input<typeof SceneTemplateCreateSchema>;

export const SceneTemplateUpdateSchema = SceneTemplateCreateSchema.partial();
export type SceneTemplateUpdate = z.input<typeof SceneTemplateUpdateSchema>;

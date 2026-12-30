import { z } from "zod";

/** Identificadores: UUID v4 generados localmente (crypto.randomUUID). */
export const IdSchema = z.string().min(1).max(64);
export type Id = z.infer<typeof IdSchema>;

/** Fecha ISO-8601 con zona (siempre UTC al persistir). */
export const IsoDateSchema = z.iso.datetime({ offset: true });
export type IsoDate = z.infer<typeof IsoDateSchema>;

/** Segundos relativos al inicio del VOD (precisión ms). */
export const SecondsSchema = z.number().nonnegative().finite();

export const TimeRangeSchema = z
  .object({
    startSec: SecondsSchema,
    endSec: SecondsSchema,
  })
  .refine((r) => r.endSec > r.startSec, { message: "endSec debe ser mayor que startSec" });
export type TimeRange = z.infer<typeof TimeRangeSchema>;

export const PlatformSourceSchema = z.enum(["twitch", "kick", "local"]);
export type PlatformSource = z.infer<typeof PlatformSourceSchema>;

export const PublishTargetSchema = z.enum(["youtube", "youtube_shorts", "tiktok", "instagram_reels"]);
export type PublishTarget = z.infer<typeof PublishTargetSchema>;

export const JsonRecordSchema = z.record(z.string(), z.unknown());

export const ApiErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export const paginated = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    total: z.number().int().nonnegative(),
  });

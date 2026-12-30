import { z } from "zod";
import { IdSchema, IsoDateSchema, PublishTargetSchema } from "./common.js";

export const PublishPrivacySchema = z.enum(["private", "unlisted", "scheduled", "public"]);
export type PublishPrivacy = z.infer<typeof PublishPrivacySchema>;

export const PublishJobStatusSchema = z.enum([
  "draft",
  "queued",
  "uploading",
  "processing", // procesando en la plataforma
  "scheduled",
  "published",
  "failed",
  "cancelled",
]);
export type PublishJobStatus = z.infer<typeof PublishJobStatusSchema>;

export const PublishMetadataSchema = z.object({
  title: z.string().min(1).max(100),
  description: z.string().max(5000).default(""),
  tags: z.array(z.string().max(100)).max(50).default([]),
  /** YouTube categoryId (20 = Gaming). */
  categoryId: z.string().default("20"),
  thumbnailPath: z.string().nullable().default(null),
  madeForKids: z.boolean().default(false),
  /** Capítulos para vídeos largos (se insertan en la descripción). */
  chapters: z
    .array(z.object({ atSec: z.number().nonnegative(), title: z.string().min(1).max(100) }))
    .default([]),
});
export type PublishMetadata = z.infer<typeof PublishMetadataSchema>;

export const PublishJobSchema = z
  .object({
    id: IdSchema,
    clipId: IdSchema,
    target: PublishTargetSchema,
    /** Regla de seguridad: nunca "public" sin aprobación explícita previa. */
    privacy: PublishPrivacySchema,
    scheduledAt: IsoDateSchema.nullable(),
    status: PublishJobStatusSchema,
    metadata: PublishMetadataSchema,
    externalId: z.string().nullable(),
    externalUrl: z.url().nullable(),
    attempts: z.number().int().nonnegative(),
    error: z.string().nullable(),
    approvedAt: IsoDateSchema.nullable(),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema,
  })
  .refine((j) => j.privacy !== "scheduled" || j.scheduledAt !== null, {
    message: "privacy=scheduled requiere scheduledAt",
    path: ["scheduledAt"],
  })
  .refine((j) => j.privacy !== "public" || j.approvedAt !== null, {
    message: "No se puede publicar en público sin aprobación humana previa",
    path: ["approvedAt"],
  });
export type PublishJob = z.infer<typeof PublishJobSchema>;

export const ApproveAndScheduleSchema = z
  .object({
    clipId: IdSchema,
    target: PublishTargetSchema,
    privacy: z.enum(["private", "unlisted", "scheduled"]),
    scheduledAt: IsoDateSchema.nullable().default(null),
    metadata: PublishMetadataSchema,
    /** Si true, ejecuta la subida inmediatamente (o con publishAt nativo de YouTube si es scheduled). */
    dispatchNow: z.boolean().default(false),
  })
  .refine((v) => v.privacy !== "scheduled" || v.scheduledAt !== null, {
    message: "privacy=scheduled requiere scheduledAt",
    path: ["scheduledAt"],
  });
export type ApproveAndSchedule = z.input<typeof ApproveAndScheduleSchema>;

export const ApproveLongformPublishSchema = z
  .object({
    vodId: IdSchema,
    privacy: z.enum(["private", "unlisted", "scheduled"]),
    scheduledAt: IsoDateSchema.nullable().default(null),
    title: z.string().min(1).max(100),
    description: z.string().max(5000).default(""),
    tags: z.array(z.string().max(100)).max(50).default([]),
    dispatchNow: z.boolean().default(false),
  })
  .refine((v) => v.privacy !== "scheduled" || v.scheduledAt !== null, {
    message: "privacy=scheduled requiere scheduledAt",
    path: ["scheduledAt"],
  });
export type ApproveLongformPublish = z.input<typeof ApproveLongformPublishSchema>;

export const PublishPlatformIdSchema = z.enum(["youtube", "tiktok", "instagram"]);
export type PublishPlatformId = z.infer<typeof PublishPlatformIdSchema>;

export const PlatformConnectionStatusSchema = z.enum(["disconnected", "configured", "connected", "expired", "error"]);
export type PlatformConnectionStatus = z.infer<typeof PlatformConnectionStatusSchema>;

export const PlatformConnectionPublicSchema = z.object({
  platform: PublishPlatformIdSchema,
  accountName: z.string().nullable(),
  status: PlatformConnectionStatusSchema,
  scopes: z.array(z.string()),
  hasClientCredentials: z.boolean(),
  hasTokens: z.boolean(),
  redirectUri: z.string(),
  updatedAt: IsoDateSchema,
});
export type PlatformConnectionPublic = z.infer<typeof PlatformConnectionPublicSchema>;

export const PlatformOAuthConfigInputSchema = z.object({
  clientId: z.string().min(3).max(300),
  clientSecret: z.string().max(300).optional(),
});
export type PlatformOAuthConfigInput = z.input<typeof PlatformOAuthConfigInputSchema>;

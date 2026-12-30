import { z } from "zod";
import { AIProviderSettingsSchema } from "./ai.js";
import { HypeWeightsSchema } from "./hype.js";

/**
 * Ajustes de la app persistidos en SQLite (tabla settings, clave → JSON).
 * Nunca hay rutas absolutas hardcodeadas: si un binario no está en PATH, el usuario indica su ruta aquí.
 */
export const ToolPathsSchema = z.object({
  ffmpeg: z.string().nullable().default(null),
  ffprobe: z.string().nullable().default(null),
  ytDlp: z.string().nullable().default(null),
  twitchDownloader: z.string().nullable().default(null),
  agy: z.string().nullable().default(null),
  copilot: z.string().nullable().default(null),
});
export type ToolPaths = z.infer<typeof ToolPathsSchema>;

export const TwitchSettingsSchema = z.object({
  clientId: z.string().nullable().default(null),
  /** Secreto de la app de Twitch introducido por el usuario. TODO(phase-4): mover a keychain del SO (Electron safeStorage). */
  clientSecret: z.string().nullable().default(null),
  channelLogin: z.string().nullable().default(null),
});

export const KickSettingsSchema = z.object({
  channelSlug: z.string().nullable().default(null),
  /** Carpeta local con grabaciones OBS de los directos de Kick (fallback). */
  obsFolder: z.string().nullable().default(null),
});

export const StorageSettingsSchema = z.object({
  /** Carpeta de trabajo (audio, segmentos, renders). null → <dataDir>/workspace */
  workspaceDir: z.string().nullable().default(null),
  /** Carpeta de grabaciones OBS a escanear. */
  obsRecordingsDir: z.string().nullable().default(null),
});

export const MediaWorkerSettingsSchema = z.object({
  baseUrl: z.url().default("http://127.0.0.1:4318"),
  whisperModel: z.enum(["tiny", "base", "small", "medium", "large-v3-turbo"]).default("small"),
  /** Idioma ("es", "en" o "auto"). */
  whisperLanguage: z.string().min(2).max(10).default("es"),
  /** Umbral mínimo 0..100 para elevar una ventana de Hype a candidata IA. */
  minHypeScore: z.number().min(10).max(95).default(42),
  /** Máximo de bloques candidatos (±45s) enviados a la IA por VOD para ahorrar cuota. */
  maxCandidateWindows: z.number().int().min(1).max(25).default(10),
});

export const AppSettingsSchema = z.object({
  ai: AIProviderSettingsSchema.default(AIProviderSettingsSchema.parse({})),
  tools: ToolPathsSchema.default(ToolPathsSchema.parse({})),
  twitch: TwitchSettingsSchema.default(TwitchSettingsSchema.parse({})),
  kick: KickSettingsSchema.default(KickSettingsSchema.parse({})),
  storage: StorageSettingsSchema.default(StorageSettingsSchema.parse({})),
  mediaWorker: MediaWorkerSettingsSchema.default(MediaWorkerSettingsSchema.parse({})),
  hype: HypeWeightsSchema.default(HypeWeightsSchema.parse({})),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const SETTINGS_KEYS = ["ai", "tools", "twitch", "kick", "storage", "mediaWorker", "hype"] as const satisfies readonly (keyof AppSettings)[];
export type SettingsKey = (typeof SETTINGS_KEYS)[number];

/** Versión pública (sin secretos) que se envía al frontend. */
export const PublicSettingsSchema = AppSettingsSchema.extend({
  twitch: TwitchSettingsSchema.omit({ clientSecret: true }).extend({ hasClientSecret: z.boolean() }),
});
export type PublicSettings = z.infer<typeof PublicSettingsSchema>;

/**
 * Patch parcial. Deliberadamente "suelto": en Zod 4 los `.default()` se aplican dentro de `.partial()`,
 * lo que rellenaría con valores por defecto campos no enviados. El backend hace deep-merge sobre los
 * ajustes actuales y valida el resultado COMPLETO con AppSettingsSchema.
 */
const PatchSection = z.record(z.string(), z.unknown()).optional();
export const SettingsPatchSchema = z.strictObject({
  ai: PatchSection,
  tools: PatchSection,
  twitch: PatchSection,
  kick: PatchSection,
  storage: PatchSection,
  mediaWorker: PatchSection,
  hype: PatchSection,
});
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

/** Tipo de ayuda para el frontend: patch profundo tipado. */
export type DeepPartial<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;
export type TypedSettingsPatch = DeepPartial<AppSettings>;

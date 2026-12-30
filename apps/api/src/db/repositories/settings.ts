import {
  AppSettingsSchema,
  SETTINGS_KEYS,
  type AppSettings,
  type PublicSettings,
  type SettingsKey,
  type SettingsPatch,
} from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { nowIso, parseJson } from "./util.js";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Deep-merge: objetos se fusionan, arrays y primitivos se reemplazan, `undefined` se ignora. */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch === undefined ? base : patch) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = isPlainObject(out[k]) && isPlainObject(v) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

export class SettingsRepository {
  private cache: AppSettings | null = null;
  private readonly listeners = new Set<(s: AppSettings) => void>();

  constructor(private readonly db: Database) {}

  getAll(): AppSettings {
    if (this.cache) return this.cache;
    const rows = this.db.prepare("SELECT key, value_json FROM settings").all() as { key: string; value_json: string }[];
    const raw: Record<string, unknown> = {};
    for (const r of rows) if ((SETTINGS_KEYS as readonly string[]).includes(r.key)) raw[r.key] = parseJson(r.value_json, undefined);
    // Si un valor persistido quedó obsoleto/inválido, se descarta esa sección y se usan defaults.
    const result: Record<string, unknown> = {};
    for (const key of SETTINGS_KEYS) {
      const parsed = AppSettingsSchema.shape[key].safeParse(raw[key]);
      result[key] = parsed.success ? parsed.data : AppSettingsSchema.shape[key].parse(undefined);
    }
    this.cache = AppSettingsSchema.parse(result);
    return this.cache;
  }

  get<K extends SettingsKey>(key: K): AppSettings[K] {
    return this.getAll()[key];
  }

  /** Aplica un patch profundo, valida el resultado completo y persiste solo las secciones tocadas. */
  patch(patch: SettingsPatch): AppSettings {
    const current = this.getAll();
    const merged = AppSettingsSchema.parse(deepMerge(current, patch));
    const upsert = this.db.prepare(
      "INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    );
    const ts = nowIso();
    this.db.transaction(() => {
      for (const key of SETTINGS_KEYS) if (patch[key] !== undefined) upsert.run(key, JSON.stringify(merged[key]), ts);
    })();
    this.cache = merged;
    for (const l of this.listeners) l(merged);
    return merged;
  }

  onChange(listener: (s: AppSettings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Versión sin secretos para el frontend. */
  toPublic(settings: AppSettings = this.getAll()): PublicSettings {
    const { clientSecret, ...twitch } = settings.twitch;
    return { ...settings, twitch: { ...twitch, hasClientSecret: Boolean(clientSecret) } };
  }
}

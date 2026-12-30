import { randomUUID } from "node:crypto";

export const nowIso = (): string => new Date().toISOString();
export const newId = (): string => randomUUID();

export const toBool = (v: unknown): boolean => v === 1 || v === true;
export const fromBool = (v: boolean): number => (v ? 1 : 0);

/** JSON.parse defensivo para columnas *_json (nunca lanza; devuelve fallback y deja rastro). */
export function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const toJson = (v: unknown): string => JSON.stringify(v ?? null);

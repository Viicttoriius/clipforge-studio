import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { AIRequestParsed, HealthCheckResult } from "@clipforge/shared";
import type { SettingsRepository } from "../../db/repositories/settings.js";
import { resolveBinary, runProcess } from "../../lib/proc.js";
import { AIProviderError, type AIProviderAdapter, type BuiltPrompt, type RawCompletionResult } from "./types.js";

interface AgyHeadlessEnvelope {
  conversation_id?: string;
  status?: string;
  response?: string;
  error?: string;
  structured_output?: unknown;
  duration_seconds?: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    total_tokens?: number;
  };
}

interface CachedQuota {
  checkedAt: number;
  lowestRemainingPct: number | null;
  groups: AgyQuotaGroupSummary[];
}

export interface AgyQuotaGroupSummary {
  name: string;
  lowestPct: number;
  buckets: { id: string; name: string; window: string; remainingPct: number; resetTime: string | null }[];
}

export interface AgyCatalogModel {
  id: string;
  name: string;
  group: "gemini" | "third_party";
}

const FALLBACK_AGY_MODELS: readonly AgyCatalogModel[] = [
  { id: "gemini-helium-low", name: "Gemini Helium (Low · Ultra rápido)", group: "gemini" },
  { id: "gemini-helium-high", name: "Gemini Helium (High)", group: "gemini" },
  { id: "gemini-4-neon-medium", name: "Gemini Neon (Medium)", group: "gemini" },
  { id: "gemini-4-neon-high", name: "Gemini Neon (High · Razonamiento Pro)", group: "gemini" },
  { id: "gemini-4-carbon-high", name: "Gemini Carbon (High)", group: "gemini" },
  { id: "gemini-4-hydrogen-high", name: "Gemini Hydrogen (High)", group: "gemini" },
];

export function parseAgyModelsOutput(stdout: string): AgyCatalogModel[] {
  const models: AgyCatalogModel[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line) || /^usage:/i.test(line)) continue;
    const tabIdx = line.indexOf("\t");
    const [idPart, labelPart] =
      tabIdx > 0 ? [line.slice(0, tabIdx).trim(), line.slice(tabIdx + 1).trim()] : [line, line];
    if (!idPart || /\s/.test(idPart) || seen.has(idPart)) continue;
    seen.add(idPart);
    const isThirdParty = /claude|gpt|sonnet|opus/i.test(idPart);
    models.push({
      id: idPart,
      name: labelPart || idPart,
      group: isThirdParty ? "third_party" : "gemini",
    });
  }
  return models;
}

/**
 * Extrae las barras de cuota reales de `agy usage --json` (compatible con `command.data.groups[].buckets[].remaining_fraction`
 * de Antigravity CLI 1.6+ y formatos previos). Filtra al grupo de modelos relevante (por defecto Gemini) para que un 0%
 * en modelos terceros no bloquee Gemini cuando Gemini tiene cuota disponible.
 */
export function parseAgyQuotaGroups(payload: unknown): AgyQuotaGroupSummary[] {
  if (!payload || typeof payload !== "object") return [];
  const cmd = (payload as { command?: { data?: { groups?: unknown[] } } }).command;
  const groups = cmd?.data?.groups;
  if (!Array.isArray(groups)) return [];

  const out: AgyQuotaGroupSummary[] = [];
  for (const g of groups) {
    if (!g || typeof g !== "object") continue;
    const gObj = g as { name?: string; buckets?: unknown[] };
    const buckets: AgyQuotaGroupSummary["buckets"] = [];
    for (const b of gObj.buckets ?? []) {
      if (!b || typeof b !== "object") continue;
      const bObj = b as {
        id?: string;
        name?: string;
        window?: string;
        remaining_fraction?: number;
        reset_time?: string;
      };
      if (typeof bObj.remaining_fraction === "number") {
        buckets.push({
          id: bObj.id ?? "quota",
          name: bObj.name ?? "Quota",
          window: bObj.window ?? "",
          remainingPct: Math.round(bObj.remaining_fraction * 1000) / 10,
          resetTime: bObj.reset_time ?? null,
        });
      }
    }
    if (buckets.length > 0) {
      out.push({
        name: gObj.name ?? "Models",
        lowestPct: Math.min(...buckets.map((x) => x.remainingPct)),
        buckets,
      });
    }
  }
  return out;
}

function extractLowestQuotaPercent(payload: unknown, configuredModel: string | null): number | null {
  const groups = parseAgyQuotaGroups(payload);
  if (groups.length > 0) {
    const wantsThirdParty = configuredModel ? /claude|gpt|sonnet|opus/i.test(configuredModel) : false;
    const targetGroup =
      groups.find((g) => (wantsThirdParty ? /claude|gpt/i.test(g.name) : /gemini/i.test(g.name))) ?? groups[0]!;
    return targetGroup.lowestPct;
  }

  const found: number[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (
        typeof v === "number" &&
        Number.isFinite(v) &&
        v >= 0 &&
        v <= 100 &&
        /remaining.*(pct|percent)|percent.*left|quota.*percent/i.test(k)
      ) {
        found.push(v);
      } else if (typeof v === "object") {
        visit(v);
      }
    }
  };
  visit(payload);
  return found.length > 0 ? Math.min(...found) : null;
}

/**
 * Adaptador para Antigravity CLI (`agy`) en modo headless JSON:
 *  - Control preventivo de cuota con `agy usage --json` (cacheado 60s)
 *  - Ejecución estructurada con `agy -p ... --output-format json --json-schema <file>`
 *  - Referencia de fotogramas locales (`@ruta`) para análisis visual multimodal
 */
export class AntigravityCliAdapter implements AIProviderAdapter {
  readonly id = "antigravity" as const;
  readonly supportsVision = true;

  private quotaCache: CachedQuota | null = null;
  private modelsCache: { checkedAt: number; live: boolean; models: AgyCatalogModel[] } | null = null;

  constructor(
    private readonly settings: SettingsRepository,
    private readonly tmpDir: string,
  ) {}

  private resolveAgy(): string | null {
    return resolveBinary(this.settings.get("tools").agy, ["agy"]);
  }

  async inspectQuota(bin: string, force = false): Promise<CachedQuota> {
    const now = Date.now();
    if (!force && this.quotaCache && now - this.quotaCache.checkedAt < 60_000) {
      return this.quotaCache;
    }
    const res = await runProcess(bin, ["usage", "--json"], { timeoutMs: 12_000 });
    let lowestRemainingPct: number | null = null;
    let groups: AgyQuotaGroupSummary[] = [];
    const configuredModel = this.settings.get("ai").antigravity.model;
    if (res.exitCode === 0 && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout.trim()) as unknown;
        groups = parseAgyQuotaGroups(parsed);
        lowestRemainingPct = extractLowestQuotaPercent(parsed, configuredModel);
      } catch {
        const matches = [...res.stdout.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1]));
        if (matches.length > 0) lowestRemainingPct = Math.min(...matches);
      }
    }
    this.quotaCache = { checkedAt: now, lowestRemainingPct, groups };
    return this.quotaCache;
  }

  async complete(prompt: BuiltPrompt, _req: AIRequestParsed, timeoutMs: number): Promise<RawCompletionResult> {
    const cfg = this.settings.get("ai").antigravity;
    if (!cfg.enabled) {
      throw new AIProviderError("antigravity", "unavailable", "Antigravity CLI está desactivado en ajustes");
    }

    const bin = this.resolveAgy();
    if (!bin) {
      throw new AIProviderError("antigravity", "unavailable", "Ejecutable `agy` no encontrado en PATH ni en ajustes");
    }

    const quota = await this.inspectQuota(bin);
    if (quota.lowestRemainingPct !== null && quota.lowestRemainingPct < cfg.minQuotaPercent) {
      throw new AIProviderError(
        "antigravity",
        "quota",
        `Cuota restante en Antigravity (${quota.lowestRemainingPct}%) inferior al umbral configurado (${cfg.minQuotaPercent}%)`,
      );
    }

    for (const fp of prompt.framePaths) {
      if (!existsSync(fp)) {
        throw new AIProviderError("antigravity", "provider_error", `Fotograma no encontrado: ${fp}`);
      }
    }

    const schemaFile = join(this.tmpDir, `agy-schema-${randomUUID()}.json`);
    writeFileSync(schemaFile, JSON.stringify(prompt.jsonSchema), "utf8");

    try {
      const frameRefs =
        prompt.framePaths.length > 0
          ? `\n\nFotogramas locales a inspeccionar en orden:\n${prompt.framePaths.map((p, i) => `${i}: @${p}`).join("\n")}`
          : "";
      const combinedPrompt = `${prompt.systemPrompt}\n\n---\n${prompt.userPrompt}${frameRefs}`;
      const timeoutSec = Math.max(10, Math.ceil(timeoutMs / 1000));

      const args: string[] = [
        "-p",
        combinedPrompt,
        "--output-format",
        "json",
        "--json-schema",
        schemaFile,
        "--print-timeout",
        `${timeoutSec}s`,
      ];
      if (cfg.model) args.push("--model", cfg.model);
      if (cfg.effort) args.push("--effort", cfg.effort);

      const res = await runProcess(bin, args, { timeoutMs: timeoutMs + 5_000 });

      if (res.notFound) {
        throw new AIProviderError("antigravity", "unavailable", "No se pudo ejecutar `agy` (ENOENT)");
      }
      if (res.timedOut) {
        throw new AIProviderError("antigravity", "timeout", `Antigravity CLI superó el timeout de ${timeoutMs}ms`);
      }

      const combinedErr = `${res.stderr}\n${res.stdout}`.trim();
      if (/authentication required|not authenticated|sign in/i.test(combinedErr) && res.exitCode !== 0) {
        throw new AIProviderError(
          "antigravity",
          "unavailable",
          "Antigravity CLI requiere autenticación previa (`agy` interactivo).",
        );
      }

      let envelope: AgyHeadlessEnvelope;
      try {
        envelope = JSON.parse(res.stdout.trim()) as AgyHeadlessEnvelope;
      } catch {
        throw new AIProviderError(
          "antigravity",
          res.exitCode === 0 ? "invalid_json" : "provider_error",
          `Salida no JSON de agy (exit=${res.exitCode}): ${combinedErr.slice(0, 400)}`,
          res.stdout,
        );
      }

      if (envelope.status && envelope.status !== "SUCCESS") {
        const errText = envelope.error ?? `Estado terminal ${envelope.status}`;
        const kind = /quota|rate.?limit|429|credits/i.test(errText) ? "quota" : "provider_error";
        throw new AIProviderError("antigravity", kind, `Antigravity CLI error: ${errText}`);
      }

      return {
        model: cfg.model ?? "agy-default",
        rawText:
          envelope.structured_output !== undefined
            ? JSON.stringify(envelope.structured_output)
            : (envelope.response ?? ""),
        structuredData: envelope.structured_output,
        usage: envelope.usage
          ? {
              inputTokens: envelope.usage.input_tokens ?? null,
              outputTokens: envelope.usage.output_tokens ?? null,
            }
          : null,
      };
    } finally {
      try {
        unlinkSync(schemaFile);
      } catch {
        // ignorar
      }
    }
  }

  async listAvailableModels(force = false): Promise<{ live: boolean; models: AgyCatalogModel[] }> {
    const now = Date.now();
    if (!force && this.modelsCache && now - this.modelsCache.checkedAt < 300_000) {
      return { live: this.modelsCache.live, models: this.modelsCache.models };
    }
    const bin = this.resolveAgy();
    if (!bin) {
      return { live: false, models: [...FALLBACK_AGY_MODELS] };
    }
    const res = await runProcess(bin, ["models"], { timeoutMs: 12_000 });
    if (res.exitCode === 0 && res.stdout.trim()) {
      const parsed = parseAgyModelsOutput(res.stdout);
      if (parsed.length > 0) {
        this.modelsCache = { checkedAt: now, live: true, models: parsed };
        return { live: true, models: parsed };
      }
    }
    return { live: false, models: [...FALLBACK_AGY_MODELS] };
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const started = Date.now();
    const bin = this.resolveAgy();
    if (!bin) {
      return {
        id: "agy",
        label: "Antigravity CLI (agy)",
        status: "missing",
        required: false,
        version: null,
        detail: "El binario `agy` no está en PATH ni tiene ruta configurada en ajustes.",
        fix: "Instala Google Antigravity CLI desde https://antigravity.google y autentícate ejecutando `agy` una vez, o configura su ruta en Ajustes.",
        latencyMs: Date.now() - started,
        meta: {},
      };
    }

    const ver = await runProcess(bin, ["--version"], { timeoutMs: 6_000 });
    const version = ver.exitCode === 0 ? (ver.stdout.trim().split(/\r?\n/)[0] ?? "agy") : null;

    const usage = await runProcess(bin, ["usage", "--json"], { timeoutMs: 10_000 });
    const errOut = `${usage.stderr}\n${usage.stdout}`;
    if (/authentication required|not signed in|login/i.test(errOut) && usage.exitCode !== 0) {
      return {
        id: "agy",
        label: "Antigravity CLI (agy)",
        status: "unauthenticated",
        required: false,
        version,
        detail: "CLI instalado pero sin sesión activa en caché.",
        fix: "Abre un terminal y ejecuta `agy` de forma interactiva una vez para iniciar sesión.",
        latencyMs: Date.now() - started,
        meta: { bin },
      };
    }

    let lowestRemainingPct: number | null = null;
    let groups: AgyQuotaGroupSummary[] = [];
    if (usage.exitCode === 0 && usage.stdout.trim()) {
      try {
        const parsed = JSON.parse(usage.stdout.trim());
        groups = parseAgyQuotaGroups(parsed);
        lowestRemainingPct = extractLowestQuotaPercent(parsed, this.settings.get("ai").antigravity.model);
      } catch {
        // cuentas API-key o salida textual
      }
    }

    return {
      id: "agy",
      label: "Antigravity CLI (Google)",
      status: ver.exitCode === 0 ? "ok" : "degraded",
      required: false,
      version,
      detail:
        lowestRemainingPct !== null
          ? `Sesión Google activa · Cuota Gemini disponible: ${lowestRemainingPct}%`
          : "Sesión Google activa · Headless JSON listo",
      fix: null,
      latencyMs: Date.now() - started,
      meta: { bin, lowestRemainingPct, groups },
    };
  }
}

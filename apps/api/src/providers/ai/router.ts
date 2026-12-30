import { randomUUID } from "node:crypto";
import {
  AI_TASK_OUTPUT_SCHEMAS,
  AIRequestSchema,
  VISION_TASKS,
  type AIAttempt,
  type AIProviderId,
  type AIRequest,
  type AIRequestParsed,
  type AIResponse,
  type AITask,
  type AITaskOutput,
} from "@clipforge/shared";
import type { AIUsageRepository } from "../../db/repositories/aiUsage.js";
import type { SettingsRepository } from "../../db/repositories/settings.js";
import type { EventBus } from "../../lib/events.js";
import { parseJsonStrict } from "./jsonExtract.js";
import { buildPromptForRequest } from "./prompts.js";
import { AIProviderError, type AIProviderAdapter, type AIErrorKind } from "./types.js";

export class AllAIProvidersFailedError extends Error {
  constructor(
    public readonly task: AITask,
    public readonly attempts: readonly AIAttempt[],
  ) {
    const summary = attempts.map((a) => `${a.provider}#${a.attempt}(${a.errorKind}): ${a.error}`).join(" | ");
    super(`Todos los proveedores de IA fallaron para la tarea "${task}": ${summary || "sin proveedores habilitados"}`);
    this.name = "AllAIProvidersFailedError";
  }
}

export class AIProviderRouter {
  private readonly adapters: ReadonlyMap<AIProviderId, AIProviderAdapter>;

  constructor(
    adapters: readonly AIProviderAdapter[],
    private readonly settings: SettingsRepository,
    private readonly usageRepo: AIUsageRepository,
    private readonly events?: EventBus,
  ) {
    this.adapters = new Map(adapters.map((a) => [a.id, a]));
  }

  getAdapter(id: AIProviderId): AIProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  /**
   * Determina el orden de proveedores para una petición según:
   *  - `mode`: `local_only` → solo `ollama`; `cloud_preferred` → nube primero; `hybrid` → política por tarea
   *  - `preferredProvider` + `strictProvider`
   *  - Soporte de visión para tareas multimodales
   *  - Flag `enabled` de cada proveedor en `settings.ai`
   */
  resolveProviderChain(req: AIRequestParsed): AIProviderId[] {
    const cfg = this.settings.get("ai");
    const needsVision = VISION_TASKS.includes(req.task);

    let chain: AIProviderId[];
    if (cfg.mode === "local_only") {
      chain = ["ollama"];
    } else if (cfg.mode === "cloud_preferred") {
      const base = cfg.policy[req.task] ?? ["copilot", "antigravity", "ollama"];
      chain = [...base.filter((p) => p !== "ollama"), "ollama"];
    } else {
      chain = [...(cfg.policy[req.task] ?? ["copilot", "antigravity", "ollama"])];
    }

    if (req.preferredProvider) {
      chain = req.strictProvider
        ? [req.preferredProvider]
        : [req.preferredProvider, ...chain.filter((p) => p !== req.preferredProvider)];
    }

    const seen = new Set<AIProviderId>();
    return chain.filter((id) => {
      if (seen.has(id)) return false;
      seen.add(id);
      const adapter = this.adapters.get(id);
      if (!adapter) return false;
      if (needsVision && !adapter.supportsVision) return false;
      return cfg[id].enabled;
    });
  }

  /**
   * Ejecuta una solicitud de IA validando estrictamente la salida con Zod.
   * Reintenta hasta `maxValidationRetries` (máx. 2) ante JSON malformado o discordancia de esquema,
   * hace fallback automático entre proveedores y persiste cada intento en `ai_usage_logs`.
   */
  async execute<T extends AITask = AITask>(
    rawRequest: AIRequest & { task: T },
  ): Promise<AIResponse<AITaskOutput<T>>> {
    const req = AIRequestSchema.parse(rawRequest);
    const requestId = req.requestId ?? randomUUID();
    const aiCfg = this.settings.get("ai");
    const maxRetries = Math.min(2, Math.max(0, aiCfg.maxValidationRetries));
    const outputSchema = AI_TASK_OUTPUT_SCHEMAS[req.task];
    const chain = this.resolveProviderChain(req);

    const attempts: AIAttempt[] = [];

    for (const providerId of chain) {
      const adapter = this.adapters.get(providerId);
      if (!adapter) continue;

      let retryFeedback: string | undefined;

      for (let retry = 0; retry <= maxRetries; retry++) {
        const attemptNum = retry + 1;
        const started = Date.now();
        let modelUsed: string | null = null;
        let inputTokens: number | null = null;
        let outputTokens: number | null = null;

        try {
          const prompt = buildPromptForRequest(req, retryFeedback);
          const completion = await adapter.complete(prompt, req, aiCfg.timeoutMs);
          modelUsed = completion.model;
          inputTokens = completion.usage?.inputTokens ?? null;
          outputTokens = completion.usage?.outputTokens ?? null;

          let rawJson: unknown;
          if (completion.structuredData !== undefined) {
            rawJson = completion.structuredData;
          } else {
            try {
              rawJson = parseJsonStrict(completion.rawText);
            } catch (syntaxErr) {
              throw new AIProviderError(
                providerId,
                "invalid_json",
                `JSON malformado: ${syntaxErr instanceof Error ? syntaxErr.message : String(syntaxErr)}`,
                completion.rawText,
              );
            }
          }

          const validated = outputSchema.safeParse(rawJson);
          if (!validated.success) {
            const issues = validated.error.issues
              .map((iss) => `${iss.path.join(".") || "<root>"}: ${iss.message}`)
              .join("; ");
            throw new AIProviderError(providerId, "schema_mismatch", `Validación Zod fallida: ${issues}`);
          }

          const latencyMs = Date.now() - started;
          const okAttempt: AIAttempt = {
            provider: providerId,
            model: modelUsed,
            attempt: attemptNum,
            ok: true,
            latencyMs,
            error: null,
            errorKind: null,
          };
          attempts.push(okAttempt);
          this.recordUsage({
            requestId,
            task: req.task,
            provider: providerId,
            model: modelUsed,
            attempt: attemptNum,
            success: true,
            errorKind: null,
            error: null,
            latencyMs,
            inputTokens,
            outputTokens,
            vodId: req.vodId ?? null,
          });

          return {
            requestId,
            task: req.task,
            provider: providerId,
            model: modelUsed,
            data: validated.data as AITaskOutput<T>,
            latencyMs,
            usage: { inputTokens, outputTokens },
            attempts,
          };
        } catch (err) {
          const latencyMs = Date.now() - started;
          const kind: AIErrorKind = err instanceof AIProviderError ? err.kind : "provider_error";
          const message = err instanceof Error ? err.message : String(err);

          attempts.push({
            provider: providerId,
            model: modelUsed,
            attempt: attemptNum,
            ok: false,
            latencyMs,
            error: message,
            errorKind: kind,
          });

          this.recordUsage({
            requestId,
            task: req.task,
            provider: providerId,
            model: modelUsed,
            attempt: attemptNum,
            success: false,
            errorKind: kind,
            error: message.slice(0, 1_000),
            latencyMs,
            inputTokens,
            outputTokens,
            vodId: req.vodId ?? null,
          });

          // Solo reintentamos en el mismo proveedor si la respuesta llegó pero el JSON/esquema era inválido.
          const isRetryableValidation = kind === "invalid_json" || kind === "schema_mismatch";
          if (isRetryableValidation && retry < maxRetries) {
            retryFeedback = message;
            continue;
          }
          // Unavailable, quota, timeout o agotados los 2 reintentos → saltamos al siguiente proveedor.
          break;
        }
      }
    }

    throw new AllAIProvidersFailedError(req.task, attempts);
  }

  private recordUsage(entry: Parameters<AIUsageRepository["record"]>[0]): void {
    try {
      this.usageRepo.record(entry);
    } catch {
      // nunca tumbar una inferencia válida por fallo secundario de log
    }
    this.events?.broadcast({
      type: "ai.call",
      requestId: entry.requestId,
      task: entry.task,
      provider: entry.provider,
      ok: entry.success,
      latencyMs: entry.latencyMs,
    });
  }

  async dispose(): Promise<void> {
    for (const adapter of this.adapters.values()) {
      if (adapter.dispose) await adapter.dispose();
    }
  }
}

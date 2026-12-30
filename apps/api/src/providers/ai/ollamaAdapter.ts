import { existsSync, readFileSync } from "node:fs";
import type { AIRequestParsed, HealthCheckResult } from "@clipforge/shared";
import type { SettingsRepository } from "../../db/repositories/settings.js";
import { AIProviderError, type AIProviderAdapter, type BuiltPrompt, type RawCompletionResult } from "./types.js";

interface OllamaChatResponse {
  model?: string;
  message?: { role: string; content: string };
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

interface OllamaTagsResponse {
  models?: { name: string; size?: number }[];
}

/**
 * Adaptador HTTP local para Ollama (`/api/chat` con `format: jsonSchema`),
 * usado como fallback universal sin coste y motor primario para limpieza masiva de subtítulos.
 */
export class OllamaAdapter implements AIProviderAdapter {
  readonly id = "ollama" as const;
  readonly supportsVision = true;

  constructor(private readonly settings: SettingsRepository) {}

  async complete(prompt: BuiltPrompt, _req: AIRequestParsed, timeoutMs: number): Promise<RawCompletionResult> {
    const cfg = this.settings.get("ai").ollama;
    if (!cfg.enabled) {
      throw new AIProviderError("ollama", "unavailable", "Ollama está desactivado en ajustes");
    }

    const needsVision = prompt.framePaths.length > 0;
    const model = needsVision ? cfg.visionModel : cfg.model;
    const images: string[] = [];

    for (const fp of prompt.framePaths) {
      if (!existsSync(fp)) {
        throw new AIProviderError("ollama", "provider_error", `Fotograma no encontrado: ${fp}`);
      }
      images.push(readFileSync(fp).toString("base64"));
    }

    const baseUrl = cfg.baseUrl.replace(/\/+$/, "");
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model,
          stream: false,
          format: prompt.jsonSchema,
          options: { temperature: 0.2 },
          messages: [
            { role: "system", content: prompt.systemPrompt },
            {
              role: "user",
              content: prompt.userPrompt,
              ...(images.length > 0 ? { images } : {}),
            },
          ],
        }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/timeout|aborted/i.test(msg)) {
        throw new AIProviderError("ollama", "timeout", `Ollama superó el timeout de ${timeoutMs}ms`);
      }
      throw new AIProviderError("ollama", "unavailable", `No se pudo conectar con Ollama en ${baseUrl}: ${msg}`);
    }

    const text = await res.text();
    let payload: OllamaChatResponse = {};
    try {
      payload = JSON.parse(text) as OllamaChatResponse;
    } catch {
      // mantenido abajo
    }

    if (!res.ok) {
      const detail = payload.error ?? text.slice(0, 300);
      const kind = res.status === 404 || /not found/i.test(detail) ? "unavailable" : "provider_error";
      throw new AIProviderError("ollama", kind, `Ollama HTTP ${res.status} (modelo ${model}): ${detail}`);
    }

    return {
      model: payload.model ?? model,
      rawText: payload.message?.content ?? "",
      usage: {
        inputTokens: payload.prompt_eval_count ?? null,
        outputTokens: payload.eval_count ?? null,
      },
    };
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const started = Date.now();
    const cfg = this.settings.get("ai").ollama;
    const baseUrl = cfg.baseUrl.replace(/\/+$/, "");

    try {
      const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(3_500) });
      if (!res.ok) {
        return {
          id: "ollama",
          label: "Ollama Local",
          status: "error",
          required: false,
          version: null,
          detail: `Servidor respondió HTTP ${res.status} en ${baseUrl}`,
          fix: "Verifica que el servicio `ollama serve` esté ejecutándose correctamente.",
          latencyMs: Date.now() - started,
          meta: { baseUrl },
        };
      }

      const data = (await res.json()) as OllamaTagsResponse;
      const installed = (data.models ?? []).map((m) => m.name);
      const hasTextModel = installed.some((n) => n === cfg.model || n.startsWith(`${cfg.model}:`));
      const hasVisionModel = installed.some((n) => n === cfg.visionModel || n.startsWith(`${cfg.visionModel}:`));

      if (installed.length === 0 || !hasTextModel) {
        return {
          id: "ollama",
          label: "Ollama Local",
          status: "degraded",
          required: false,
          version: `${installed.length} modelos`,
          detail: installed.length
            ? `Activo (${installed.join(", ")}), pero falta el modelo configurado "${cfg.model}".`
            : "Demonio Ollama activo pero sin modelos descargados.",
          fix: `Ejecuta \`ollama pull ${cfg.model}\` (y \`ollama pull ${cfg.visionModel}\` para visión local).`,
          latencyMs: Date.now() - started,
          meta: { baseUrl, installed, configuredModel: cfg.model, configuredVisionModel: cfg.visionModel },
        };
      }

      return {
        id: "ollama",
        label: "Ollama Local",
        status: "ok",
        required: false,
        version: `${installed.length} modelos`,
        detail: `Texto: ${cfg.model}${hasVisionModel ? ` · Visión: ${cfg.visionModel}` : " · (sin modelo de visión instalado)"}`,
        fix: hasVisionModel ? null : `Opcional visión local: \`ollama pull ${cfg.visionModel}\``,
        latencyMs: Date.now() - started,
        meta: { baseUrl, installed, hasTextModel, hasVisionModel },
      };
    } catch {
      return {
        id: "ollama",
        label: "Ollama Local",
        status: "missing",
        required: false,
        version: null,
        detail: `Sin respuesta en ${baseUrl}.`,
        fix: "Inicia Ollama (`ollama serve`) o abre la app de escritorio de Ollama y descarga un modelo (`ollama pull qwen3:8b`).",
        latencyMs: Date.now() - started,
        meta: { baseUrl },
      };
    }
  }
}

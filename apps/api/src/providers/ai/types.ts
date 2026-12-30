import type { AIProviderId, AIRequestParsed, AITask, HealthCheckResult } from "@clipforge/shared";

export type AIErrorKind =
  | "unavailable"
  | "quota"
  | "timeout"
  | "invalid_json"
  | "schema_mismatch"
  | "provider_error";

export class AIProviderError extends Error {
  constructor(
    public readonly provider: AIProviderId,
    public readonly kind: AIErrorKind,
    message: string,
    public readonly rawOutput?: string,
  ) {
    super(message);
    this.name = "AIProviderError";
  }
}

export interface BuiltPrompt {
  task: AITask;
  systemPrompt: string;
  userPrompt: string;
  jsonSchema: Record<string, unknown>;
  framePaths: string[];
}

export interface RawCompletionResult {
  model: string | null;
  rawText: string;
  /** Objeto ya parseado si el runtime devuelve structured_output directamente. */
  structuredData?: unknown;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
  } | null;
}

export interface AIProviderAdapter {
  readonly id: AIProviderId;
  readonly supportsVision: boolean;
  complete(prompt: BuiltPrompt, req: AIRequestParsed, timeoutMs: number): Promise<RawCompletionResult>;
  checkHealth(): Promise<HealthCheckResult>;
  dispose?(): Promise<void>;
}

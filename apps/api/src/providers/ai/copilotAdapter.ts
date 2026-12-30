import { existsSync } from "node:fs";
import type { AIRequestParsed, HealthCheckResult } from "@clipforge/shared";
import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";
import type { SettingsRepository } from "../../db/repositories/settings.js";
import { resolveBinary, runProcess } from "../../lib/proc.js";
import { AIProviderError, type AIProviderAdapter, type BuiltPrompt, type RawCompletionResult } from "./types.js";

export interface CopilotCatalogModel {
  id: string;
  name: string;
  vendor: string | null;
  supportsVision: boolean;
  multiplier: number | null;
}

const FALLBACK_COPILOT_MODELS: readonly CopilotCatalogModel[] = [
  { id: "gpt-4.1", name: "GPT-4.1 (Incluido 0x)", vendor: "OpenAI", supportsVision: true, multiplier: 0 },
  { id: "gpt-5-mini", name: "GPT-5 mini (Rápido)", vendor: "OpenAI", supportsVision: true, multiplier: 0 },
  { id: "gpt-5", name: "GPT-5", vendor: "OpenAI", supportsVision: true, multiplier: 1 },
  { id: "claude-sonnet-4.5", name: "Claude Sonnet 4.5", vendor: "Anthropic", supportsVision: true, multiplier: 1 },
  { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", vendor: "Google", supportsVision: true, multiplier: 1 },
];

/**
 * Adaptador para `@microsoft/copilot-sdk` (v2) reutilizando las credenciales OAuth locales de Copilot CLI (`~/.copilot`).
 * Ejecuta sesiones efímeras sin herramientas (`tools: { availableTools: [] }`) y con `responseSchema` estructurado nativo.
 */
export class CopilotSdkAdapter implements AIProviderAdapter {
  readonly id = "copilot" as const;
  readonly supportsVision = true;

  private client: CopilotClient | null = null;
  private clientPathKey: string | null = null;
  private startPromise: Promise<CopilotClient> | null = null;

  constructor(private readonly settings: SettingsRepository) {}

  private resolveCliOverride(): string | null {
    const custom = this.settings.get("tools").copilot;
    if (custom && custom.trim().length > 0) {
      return resolveBinary(custom, ["copilot"]);
    }
    return null;
  }

  private async getClient(): Promise<CopilotClient> {
    const customPath = this.resolveCliOverride();
    const pathKey = customPath ?? "__bundled_or_env__";

    if (this.client && this.clientPathKey === pathKey) {
      return this.client;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = (async () => {
      if (this.client) {
        await this.client.stop().catch(() => []);
        this.client = null;
      }

      const tryCreate = async (cliPath: string | null): Promise<CopilotClient> => {
        const c = new CopilotClient(
          cliPath
            ? { mode: "coding-agent", runtime: RuntimeConnection.forSpawnedStdio({ path: cliPath }) }
            : { mode: "coding-agent" },
        );
        await c.start();
        return c;
      };

      try {
        const c = await tryCreate(customPath);
        this.client = c;
        this.clientPathKey = pathKey;
        return c;
      } catch (primaryErr) {
        // Fallback: si el paquete nativo opcional @github/copilot-sdk-<platform> no está instalado,
        // intentamos con el binario `copilot` instalado en PATH.
        const systemCli = customPath ? null : resolveBinary(null, ["copilot"]);
        if (systemCli && !systemCli.toLowerCase().endsWith(".ps1")) {
          const c = await tryCreate(systemCli);
          this.client = c;
          this.clientPathKey = pathKey;
          return c;
        }
        throw primaryErr;
      } finally {
        this.startPromise = null;
      }
    })();

    return this.startPromise;
  }

  async complete(prompt: BuiltPrompt, _req: AIRequestParsed, timeoutMs: number): Promise<RawCompletionResult> {
    const aiCfg = this.settings.get("ai").copilot;
    if (!aiCfg.enabled) {
      throw new AIProviderError("copilot", "unavailable", "Copilot SDK está desactivado en ajustes");
    }

    let client: CopilotClient;
    try {
      client = await this.getClient();
    } catch (err) {
      throw new AIProviderError(
        "copilot",
        "unavailable",
        `No se pudo iniciar Copilot SDK runtime: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const auth = await client.getAuthStatus().catch((err) => {
      throw new AIProviderError(
        "copilot",
        "unavailable",
        `Error consultando estado OAuth de Copilot: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    if (!auth.isAuthenticated) {
      throw new AIProviderError(
        "copilot",
        "unavailable",
        auth.statusMessage ?? "Sesión de GitHub Copilot no autenticada. Ejecuta `copilot` e inicia sesión.",
      );
    }

    const needsVision = prompt.framePaths.length > 0;
    let selectedModel: string | undefined = (needsVision ? aiCfg.visionModel : aiCfg.model) ?? aiCfg.model ?? undefined;

    if (!selectedModel && needsVision) {
      const models = await client.listModels().catch(() => []);
      const visionCandidate = models.find((m) => m.capabilities?.supports?.vision);
      if (visionCandidate) selectedModel = visionCandidate.id;
    }

    for (const fp of prompt.framePaths) {
      if (!existsSync(fp)) {
        throw new AIProviderError("copilot", "provider_error", `Fotograma no encontrado en disco: ${fp}`);
      }
    }

    const session = await client
      .createSession({
        ...(selectedModel ? { model: selectedModel } : {}),
        tools: {
          availableTools: [],
        },
        systemMessage: {
          mode: "replace",
          content: prompt.systemPrompt,
        },
        permissions: {
          onRequest: () => ({
            kind: "denied-no-approval-rule-and-could-not-request-from-user",
          }),
        },
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        const kind = /quota|rate.?limit|429/i.test(msg) ? "quota" : "provider_error";
        throw new AIProviderError("copilot", kind, `No se pudo crear sesión en Copilot SDK: ${msg}`);
      });

    try {
      const attachments = prompt.framePaths.map((p, idx) => ({
        type: "file" as const,
        path: p,
        displayName: `frame_${idx}`,
      }));

      const event = await session.sendAndWait(
        {
          prompt: prompt.userPrompt,
          responseSchema: prompt.jsonSchema,
          ...(attachments.length > 0 ? { attachments } : {}),
        },
        timeoutMs,
      );

      if (!event) {
        throw new AIProviderError("copilot", "timeout", `Copilot SDK no devolvió mensaje dentro de ${timeoutMs}ms`);
      }

      return {
        model: event.data.model ?? selectedModel ?? "copilot-default",
        rawText: event.data.content ?? "",
        usage: {
          inputTokens: null,
          outputTokens: event.data.outputTokens ?? null,
        },
      };
    } catch (err) {
      if (err instanceof AIProviderError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      if (/timeout|timed out/i.test(msg)) {
        throw new AIProviderError("copilot", "timeout", msg);
      }
      if (/quota|rate.?limit|429|limit exceeded/i.test(msg)) {
        throw new AIProviderError("copilot", "quota", msg);
      }
      throw new AIProviderError("copilot", "provider_error", msg);
    } finally {
      const sid = session.sessionId;
      await session.disconnect().catch(() => undefined);
      await client.deleteSession(sid).catch(() => undefined);
    }
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const started = Date.now();
    const cliBin = resolveBinary(this.settings.get("tools").copilot, ["copilot"]);
    let cliVersion: string | null = null;
    if (cliBin) {
      const ver = await runProcess(cliBin, ["--version"], { timeoutMs: 6_000 });
      if (ver.exitCode === 0) {
        cliVersion = ver.stdout.trim().split(/\r?\n/)[0] ?? null;
      }
    }

    try {
      const client = await this.getClient();
      const [status, auth] = await Promise.all([
        client.getStatus().catch(() => null),
        client.getAuthStatus(),
      ]);
      const version = cliVersion ?? (status && "version" in status ? String(status.version) : "SDK v1");

      if (!auth.isAuthenticated) {
        return {
          id: "copilot",
          label: "GitHub Copilot SDK",
          status: "unauthenticated",
          required: false,
          version,
          detail: auth.statusMessage ?? "Runtime activo pero sin sesión OAuth iniciada.",
          fix: "Abre un terminal y ejecuta `copilot` (o `gh auth login`) para autenticar tu cuenta de GitHub Copilot.",
          latencyMs: Date.now() - started,
          meta: { authType: auth.authType ?? null, cliBin },
        };
      }

      return {
        id: "copilot",
        label: "GitHub Copilot SDK",
        status: "ok",
        required: false,
        version,
        detail: `Autenticado como ${auth.login ?? "usuario"} (${auth.authType ?? "oauth"})`,
        fix: null,
        latencyMs: Date.now() - started,
        meta: { login: auth.login ?? null, authType: auth.authType ?? null, host: auth.host ?? null, cliBin },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        id: "copilot",
        label: "GitHub Copilot SDK",
        status: cliBin ? "error" : "missing",
        required: false,
        version: cliVersion,
        detail: cliBin ? `Error conectando con Copilot runtime: ${msg}` : "No se encontró Copilot CLI ni runtime embebido.",
        fix: "Instala GitHub Copilot CLI (`npm i -g @github/copilot`) e inicia sesión ejecutando `copilot`.",
        latencyMs: Date.now() - started,
        meta: { cliBin },
      };
    }
  }

  async beginDeviceLogin(onCompleted?: (login: string | null) => void): Promise<{
    mode: "device-code" | "open-url" | "already-authenticated";
    userCode?: string;
    verificationUri?: string;
    url?: string;
    expiresIn?: number;
    login?: string | null;
  }> {
    const client = await this.getClient();
    const current = await client.getAuthStatus().catch(() => null);
    if (current?.isAuthenticated) {
      return { mode: "already-authenticated", login: current.login ?? null };
    }

    const rpc = (client as unknown as {
      rpc?: {
        account?: {
          authenticate?: {
            begin: (p: { kind: "gitHub"; method?: "device-code" | "web" }) => Promise<{ flowId: string }>;
            advance: (p: { flowId: string; allowPlaintext?: boolean }) => Promise<Record<string, unknown>>;
          };
        };
      };
    }).rpc;

    if (!rpc?.account?.authenticate) {
      throw new Error("El runtime actual de Copilot no expone login RPC; usa el botón de terminal guiado.");
    }

    const flow = await rpc.account.authenticate.begin({ kind: "gitHub", method: "device-code" });
    let step = await rpc.account.authenticate.advance({ flowId: flow.flowId, allowPlaintext: true });
    if (step.kind === "plaintext-consent-required") {
      step = await rpc.account.authenticate.advance({ flowId: flow.flowId, allowPlaintext: true });
    }

    if (step.kind === "device-code") {
      // Continuar esperando la confirmación del usuario en segundo plano
      void (async () => {
        try {
          let next = await rpc.account!.authenticate!.advance({ flowId: flow.flowId, allowPlaintext: true });
          if (next.kind === "plaintext-consent-required") {
            next = await rpc.account!.authenticate!.advance({ flowId: flow.flowId, allowPlaintext: true });
          }
          const after = await client.getAuthStatus().catch(() => null);
          if (after?.isAuthenticated && onCompleted) {
            onCompleted(after.login ?? null);
          }
        } catch {
          // expirado o cancelado
        }
      })();

      return {
        mode: "device-code",
        userCode: String(step.userCode ?? ""),
        verificationUri: String(step.verificationUri ?? "https://github.com/login/device"),
        expiresIn: Number(step.expiresIn ?? 900),
      };
    }

    if (step.kind === "open-url") {
      return { mode: "open-url", url: String(step.url ?? "") };
    }

    const recheck = await client.getAuthStatus().catch(() => null);
    if (recheck?.isAuthenticated) {
      return { mode: "already-authenticated", login: recheck.login ?? null };
    }
    throw new Error(`Paso de autenticación inesperado: ${String(step.kind ?? "unknown")}`);
  }

  async listAvailableModels(): Promise<{
    authenticated: boolean;
    login: string | null;
    live: boolean;
    models: CopilotCatalogModel[];
  }> {
    try {
      const client = await this.getClient();
      const auth = await client.getAuthStatus().catch(() => null);
      if (!auth?.isAuthenticated) {
        return {
          authenticated: false,
          login: null,
          live: false,
          models: [...FALLBACK_COPILOT_MODELS],
        };
      }
      const rawModels = await client.listModels().catch(() => []);
      if (rawModels.length === 0) {
        return {
          authenticated: true,
          login: auth.login ?? null,
          live: false,
          models: [...FALLBACK_COPILOT_MODELS],
        };
      }
      const models: CopilotCatalogModel[] = rawModels.map((m) => {
        const billingObj = m.billing as { multiplier?: number } | undefined;
        return {
          id: m.id,
          name: m.name || m.id,
          vendor: m.vendor ?? null,
          supportsVision: Boolean(m.capabilities?.supports?.vision),
          multiplier: typeof billingObj?.multiplier === "number" ? billingObj.multiplier : null,
        };
      });
      return {
        authenticated: true,
        login: auth.login ?? null,
        live: true,
        models,
      };
    } catch {
      return {
        authenticated: false,
        login: null,
        live: false,
        models: [...FALLBACK_COPILOT_MODELS],
      };
    }
  }

  async logout(): Promise<void> {
    const client = await this.getClient();
    const rpc = (client as unknown as {
      rpc?: { account?: { logoutCurrent?: () => Promise<unknown> } };
    }).rpc;
    if (rpc?.account?.logoutCurrent) {
      await rpc.account.logoutCurrent();
    }
  }

  async dispose(): Promise<void> {
    if (this.client) {
      await this.client.stop().catch(() => []);
      this.client = null;
    }
  }
}

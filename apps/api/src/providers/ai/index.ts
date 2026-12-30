import type { Repositories } from "../../db/repositories/index.js";
import type { EventBus } from "../../lib/events.js";
import { AntigravityCliAdapter } from "./antigravityAdapter.js";
import { CopilotSdkAdapter } from "./copilotAdapter.js";
import { OllamaAdapter } from "./ollamaAdapter.js";
import { AIProviderRouter, AllAIProvidersFailedError } from "./router.js";

export function createAIRouter(repos: Repositories, tmpDir: string, events?: EventBus): AIProviderRouter {
  const adapters = [
    new CopilotSdkAdapter(repos.settings),
    new AntigravityCliAdapter(repos.settings, tmpDir),
    new OllamaAdapter(repos.settings),
  ];
  return new AIProviderRouter(adapters, repos.settings, repos.aiUsage, events);
}

export { AIProviderRouter, AllAIProvidersFailedError, CopilotSdkAdapter, AntigravityCliAdapter, OllamaAdapter };
export * from "./types.js";

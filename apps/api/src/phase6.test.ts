import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAgyModelsOutput } from "./providers/ai/antigravityAdapter.js";

test("Fase 6 · Parser del catálogo `agy models` (Gemini vs terceros)", () => {
  const stdout = [
    "Fetching available models...",
    "gemini-4-neon-high\tGemini Neon (High)",
    "gemini-helium-low\tGemini Helium (Low)",
    "claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)",
    "gemini-helium-low\tDuplicado ignorado",
    "",
  ].join("\r\n");

  const models = parseAgyModelsOutput(stdout);
  assert.equal(models.length, 3);
  assert.deepEqual(models[0], { id: "gemini-4-neon-high", name: "Gemini Neon (High)", group: "gemini" });
  assert.equal(models[2]?.group, "third_party");
});

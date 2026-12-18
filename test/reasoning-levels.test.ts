import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@earendil-works/pi-tui") {
      return {
        url: "data:text/javascript,export class Text {}",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const { coercePersistedModel, normalizeModel, toProviderModels } =
  await import("../src/helpers.ts");

function stateWith(model: any) {
  return {
    config: {
      baseUrl: "https://api.venice.ai/api/v1",
      apiKeyEnv: "VENICE_API_KEY",
      enabledCatalogFamilies: ["text"],
      defaults: {},
      output: { rootDir: ".pi/venice-output" },
      storage: {
        files: {
          adapter: "local",
          local: { baseDir: ".pi/venice-output" },
        },
      },
      lastRefreshStatus: "ok",
    },
    models: [model],
    videoJobs: {},
  };
}

function rawDeepSeekModel(options = ["none", "low", "high", "max"]) {
  return {
    id: "deepseek-v4-1-flash-1214",
    type: "text",
    model_spec: {
      name: "DeepSeek V4.1 Flash (1214)",
      maxCompletionTokens: 262144,
      availableContextTokens: 1000000,
      capabilities: {
        supportsReasoning: true,
        supportsReasoningEffort: true,
        reasoningEffortOptions: options,
        defaultReasoningEffort: "high",
      },
    },
  };
}

test("catalog parsing keeps Venice reasoning effort metadata", () => {
  const model = normalizeModel(rawDeepSeekModel());

  assert.deepEqual(model.reasoningEffortOptions, [
    "none",
    "low",
    "high",
    "max",
  ]);
  assert.equal(model.defaultReasoningEffort, "high");
});

test("provider model publishes thinkingLevelMap that enables max", () => {
  const model = normalizeModel(rawDeepSeekModel());
  const [providerModel] = toProviderModels(stateWith(model));

  assert.equal(providerModel.compat.supportsReasoningEffort, true);
  assert.deepEqual(providerModel.thinkingLevelMap, {
    off: "none",
    minimal: null,
    low: "low",
    medium: null,
    high: "high",
    xhigh: null,
    max: "max",
  });
});

test("thinkingLevelMap hides levels Venice does not offer", () => {
  const gemini = normalizeModel(
    rawDeepSeekModel(["low", "medium", "high", "xhigh"]),
  );
  const [providerModel] = toProviderModels(stateWith(gemini));

  assert.deepEqual(providerModel.thinkingLevelMap, {
    off: null,
    minimal: null,
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: null,
  });
});

test("models without published effort options keep default levels", () => {
  const raw = rawDeepSeekModel();
  delete (raw.model_spec.capabilities as any).reasoningEffortOptions;
  const model = normalizeModel(raw);
  const [providerModel] = toProviderModels(stateWith(model));

  assert.equal("thinkingLevelMap" in providerModel, false);
});

test("persisted cache round-trips reasoning effort metadata", () => {
  const model = normalizeModel(rawDeepSeekModel());
  const persisted = coercePersistedModel(JSON.parse(JSON.stringify(model)));

  assert.deepEqual(persisted.reasoningEffortOptions, [
    "none",
    "low",
    "high",
    "max",
  ]);
  assert.equal(persisted.defaultReasoningEffort, "high");
});

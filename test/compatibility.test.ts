import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@earendil-works/pi-tui") {
      return {
        url: "data:text/javascript,export class Text {}",
        shortCircuit: true,
      };
    }
    if (specifier === "@earendil-works/pi-coding-agent") {
      return {
        url: "data:text/javascript,export const CONFIG_DIR_NAME = '.pi'; export function getAgentDir() { return process.env.TEST_AGENT_DIR || '/tmp/pi-venice-test-agent'; }",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const { veniceFetch } = await import("../src/api.ts");
const { STATE_ENTRY_TYPE } = await import("../src/constants.ts");
const { normalizeModel } = await import("../src/helpers.ts");
const { createVeniceRuntime } = await import("../src/runtime.ts");
const { loadPiVeniceSettings } = await import("../src/settings.ts");
const { defaultState, latestStateFromBranch } = await import("../src/state.ts");

function rawModel(id = "venice-chat") {
  return {
    id,
    type: "text",
    model_spec: {
      name: "Venice Chat",
      availableContextTokens: 128000,
      maxCompletionTokens: 8192,
      capabilities: { supportsReasoning: false },
    },
  };
}

function stateWithApiKeyEnv(apiKeyEnv = "VENICE_API_KEY") {
  return {
    ...defaultState(),
    config: { ...defaultState().config, apiKeyEnv },
    models: [normalizeModel(rawModel())],
  };
}

test("provider registration passes env interpolation and refresh callback", () => {
  const calls: Array<{ name: string; config: any }> = [];
  const runtime = createVeniceRuntime({
    registerProvider(name: string, config: any) {
      calls.push({ name, config });
    },
  } as any);

  runtime.setState(stateWithApiKeyEnv());
  runtime.registerProvider();

  assert.equal(calls[0]?.name, "venice");
  assert.equal(calls[0]?.config.apiKey, "$VENICE_API_KEY");
  assert.equal(calls[0]?.config.authHeader, true);

  runtime.setState(stateWithApiKeyEnv("CUSTOM_VENICE_KEY"));
  runtime.registerProvider();
  assert.equal(calls[1]?.config.apiKey, "$CUSTOM_VENICE_KEY");
});

test("provider refreshModels skips network when offline and updates models online", async () => {
  const calls: Array<{ name: string; config: any }> = [];
  const runtime = createVeniceRuntime({
    registerProvider(name: string, config: any) {
      calls.push({ name, config });
    },
  } as any);
  runtime.setState(stateWithApiKeyEnv());
  runtime.registerProvider();
  const config = calls[0]?.config;
  const signal = new AbortController().signal;

  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = (async () => {
    fetchCount++;
    throw new Error("offline refresh must not fetch");
  }) as typeof fetch;

  try {
    const offline = await config.refreshModels({ allowNetwork: false, signal });
    assert.equal(fetchCount, 0);
    assert.equal(offline[0]?.id, "venice-chat");

    globalThis.fetch = (async () => {
      fetchCount++;
      return new Response(JSON.stringify({ data: [rawModel("venice-refreshed")] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const online = await config.refreshModels({ allowNetwork: true, signal });
    assert.equal(fetchCount, 1);
    assert.equal(online[0]?.id, "venice-refreshed");
    assert.equal(runtime.getState().models[0]?.id, "venice-refreshed");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("state restores from the active branch and keeps tools setting", () => {
  const activeEntry = {
    type: "custom",
    customType: STATE_ENTRY_TYPE,
    data: {
      config: { baseUrl: "https://active.example", tools: false },
      models: [],
      videoJobs: {},
    },
  };
  const abandonedEntry = {
    type: "custom",
    customType: STATE_ENTRY_TYPE,
    data: {
      config: { baseUrl: "https://abandoned.example", tools: true },
      models: [],
      videoJobs: {},
    },
  };
  const ctx = {
    sessionManager: {
      getBranch: () => [activeEntry],
      getEntries: () => [activeEntry, abandonedEntry],
    },
  };

  const state = latestStateFromBranch(ctx as any);
  assert.equal(state.config.baseUrl, "https://active.example");
  assert.equal(state.config.tools, false);
});

test("media requests use Pi provider auth instead of reading auth.json directly", async () => {
  const originalFetch = globalThis.fetch;
  let authorization: string | null = null;
  let lookedUpProvider: string | undefined;
  globalThis.fetch = (async (_input: any, init: any) => {
    authorization = init?.headers?.get("Authorization") ?? null;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  try {
    await veniceFetch(
      defaultState(),
      "/image/generate",
      { method: "POST" },
      undefined,
      true,
      {
        cwd: "/tmp",
        modelRegistry: {
          async getProviderAuth(provider: string) {
            lookedUpProvider = provider;
            return { auth: { apiKey: "resolved-provider-key" } };
          },
        },
      } as any,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(lookedUpProvider, "venice");
  assert.equal(authorization, "Bearer resolved-provider-key");
});

test("project pi-venice settings load only when the project is trusted", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-venice-settings-"));
  const agentDir = join(root, "agent");
  const projectDir = join(root, "project");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({
      "pi-venice": { baseUrl: "https://global.example", tools: false },
    }),
  );
  writeFileSync(
    join(projectDir, ".pi", "settings.json"),
    JSON.stringify({
      "pi-venice": {
        baseUrl: "https://project.example",
        apiKeyEnv: "PROJECT_VENICE_KEY",
      },
    }),
  );
  const previousAgentDir = process.env.TEST_AGENT_DIR;
  process.env.TEST_AGENT_DIR = agentDir;

  try {
    const untrusted = loadPiVeniceSettings(projectDir, false);
    assert.equal(untrusted.baseUrl, "https://global.example");
    assert.equal(untrusted.apiKeyEnv, undefined);

    const trusted = loadPiVeniceSettings(projectDir, true);
    assert.equal(trusted.baseUrl, "https://project.example");
    assert.equal(trusted.apiKeyEnv, "PROJECT_VENICE_KEY");
  } finally {
    if (previousAgentDir === undefined) {
      delete process.env.TEST_AGENT_DIR;
    } else {
      process.env.TEST_AGENT_DIR = previousAgentDir;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

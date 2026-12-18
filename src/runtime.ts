import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { refreshVeniceCatalog } from "./catalog.ts";
import {
  toProviderApiKeyRef,
  toProviderModels,
  updateStatus,
} from "./helpers.ts";
import { VENICE_PROVIDER } from "./constants.ts";
import {
  applySettingsToState,
  applySettingsToGlobalState,
} from "./settings.ts";
import {
  defaultState,
  latestStateFromBranch,
  persistModelCache,
  persistState,
  loadModelCache,
} from "./state.ts";
import type { VeniceState } from "./types.ts";
import {
  completeVideoJob,
  pollForVideoJob,
  queueVideoJob,
} from "./video-jobs.ts";

export interface VeniceRuntime {
  getState(): VeniceState;
  setState(next: VeniceState): void;
  saveState(): void;
  restoreState(ctx: ExtensionContext): void;
  registerProvider(): void;
  /** Register the provider during extension load with cached models when present.
   * Pi queues factory registrations and applies them before initial model selection. */
  eagerRegisterProvider(): void;
  /** Fetch the catalog during an async factory when no cached models exist. */
  loadCatalog(signal?: AbortSignal): Promise<boolean>;
  updateStatus(ctx: ExtensionContext): void;
  refreshModels(ctx?: ExtensionContext, silent?: boolean): Promise<number>;
  queueVideo(
    ctx: ExtensionContext,
    params: any,
    signal?: AbortSignal,
  ): Promise<{ model: string; queueId: string }>;
  pollForVideo(
    ctx: ExtensionContext,
    model: string,
    queueId: string,
    options: {
      wait?: boolean;
      pollIntervalSeconds?: number;
      timeoutSeconds?: number;
      cleanup?: boolean;
      saveDir?: string;
    },
    signal?: AbortSignal,
    onUpdate?: (result: any) => void,
  ): Promise<{ status: string; summary: string; savedFiles?: any[] }>;
  completeVideo(
    model: string,
    queueId: string,
    signal?: AbortSignal,
    ctx?: ExtensionContext,
  ): Promise<void>;
}

export function createVeniceRuntime(pi: ExtensionAPI): VeniceRuntime {
  let state = defaultState();

  const hydrateCachedModels = () => {
    if (state.models.length > 0) return;
    const cached = loadModelCache();
    if (cached && cached.length > 0) {
      state = { ...state, models: cached };
    }
  };

  const runtime: VeniceRuntime = {
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    saveState: () => {
      persistState(pi, state);
    },
    restoreState: (ctx) => {
      state = latestStateFromBranch(ctx);
      hydrateCachedModels();
      state = applySettingsToState(state, ctx.cwd, ctx.isProjectTrusted());
      runtime.registerProvider();
      runtime.updateStatus(ctx);
    },
    eagerRegisterProvider: () => {
      hydrateCachedModels();
      state = applySettingsToGlobalState(state);
      if (state.models.length > 0) {
        runtime.registerProvider();
      }
    },
    loadCatalog: async (signal) => {
      try {
        state = await refreshVeniceCatalog(state, signal);
        persistModelCache(state);
        runtime.registerProvider();
        return true;
      } catch {
        return false;
      }
    },
    registerProvider: () => {
      pi.registerProvider(VENICE_PROVIDER, {
        baseUrl: state.config.baseUrl,
        apiKey: toProviderApiKeyRef(state.config.apiKeyEnv),
        authHeader: true,
        api: "openai-completions",
        models: toProviderModels(state),
        refreshModels: async (context) => {
          if (!context.allowNetwork) {
            return toProviderModels(runtime.getState());
          }
          const next = await refreshVeniceCatalog(
            runtime.getState(),
            context.signal,
          );
          state = next;
          persistModelCache(state);
          return toProviderModels(state);
        },
      });
    },
    updateStatus: (ctx) => {
      updateStatus(ctx, state);
    },
    refreshModels: async (ctx, silent = false) => {
      state = await refreshVeniceCatalog(state, ctx?.signal);
      runtime.registerProvider();
      runtime.saveState();
      if (ctx) runtime.updateStatus(ctx);
      return state.models.length;
    },
    queueVideo: async (ctx, params, signal) =>
      queueVideoJob(
        ctx,
        params,
        {
          getState: () => state,
          setState: (next) => {
            state = next;
          },
          saveState: runtime.saveState,
          updateStatus: runtime.updateStatus,
        },
        signal,
      ),
    pollForVideo: async (ctx, model, queueId, options, signal, onUpdate) =>
      pollForVideoJob(
        ctx,
        model,
        queueId,
        options,
        {
          getState: () => state,
          setState: (next) => {
            state = next;
          },
          saveState: runtime.saveState,
          updateStatus: runtime.updateStatus,
        },
        signal,
        onUpdate,
      ),
    completeVideo: async (model, queueId, signal, ctx) =>
      completeVideoJob(state, model, queueId, signal, ctx),
  };

  return runtime;
}

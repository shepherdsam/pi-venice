import { join } from "node:path";

import {
  getAgentDir,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { VENICE_PROVIDER } from "./constants.ts";
import { truncate } from "./helpers.ts";
import type { VeniceState } from "./types.ts";

async function resolveVeniceApiKey(
  state: VeniceState,
  ctx?: ExtensionContext,
): Promise<string | undefined> {
  if (ctx) {
    const auth = await ctx.modelRegistry.getProviderAuth(VENICE_PROVIDER);
    const apiKey = auth?.auth.apiKey;
    if (apiKey) return apiKey;
  }

  return process.env[state.config.apiKeyEnv];
}

async function parseResponseError(response: Response): Promise<string> {
  const contentType = response.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      const data = await response.json();
      return JSON.stringify(data);
    }
    return await response.text();
  } catch {
    return response.statusText || "Unknown error";
  }
}

export async function veniceFetch(
  state: VeniceState,
  path: string,
  init: RequestInit,
  signal?: AbortSignal,
  requireAuth = true,
  ctx?: ExtensionContext,
): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  if (!headers.has("Accept")) headers.set("Accept", "application/json");

  if (requireAuth) {
    const apiKey = await resolveVeniceApiKey(state, ctx);
    if (!apiKey) {
      throw new Error(
        `Missing Venice API key. Set ${state.config.apiKeyEnv} or configure ${join(getAgentDir(), "auth.json")} for provider \"venice\".`,
      );
    }
    headers.set("Authorization", `Bearer ${apiKey}`);
  }

  const response = await fetch(`${state.config.baseUrl}${path}`, {
    ...init,
    headers,
    signal,
  });

  if (!response.ok) {
    throw new Error(
      `Venice API ${response.status}: ${truncate(await parseResponseError(response), 300)}`,
    );
  }

  return response;
}

export async function veniceJson(
  state: VeniceState,
  path: string,
  body: any,
  signal?: AbortSignal,
  requireAuth = true,
  ctx?: ExtensionContext,
): Promise<any> {
  const response = await veniceFetch(
    state,
    path,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    },
    signal,
    requireAuth,
    ctx,
  );
  return response.json();
}

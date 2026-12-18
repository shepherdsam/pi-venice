import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerVeniceCommands } from "./commands.ts";
import { notify } from "./helpers.ts";
import { createVeniceRuntime } from "./runtime.ts";
import { registerVeniceTools } from "./tools/index.ts";

function isOfflineMode(): boolean {
  const value = process.env.PI_OFFLINE?.trim().toLowerCase();
  return Boolean(value && value !== "0" && value !== "false" && value !== "no");
}

export default async function (pi: ExtensionAPI) {
  const runtime = createVeniceRuntime(pi);

  runtime.eagerRegisterProvider();
  if (runtime.getState().models.length === 0 && !isOfflineMode()) {
    await runtime.loadCatalog(AbortSignal.timeout(15_000));
  }

  registerVeniceCommands(pi, runtime);

  let toolsRegistered = false;
  const ensureToolsRegistered = () => {
    if (toolsRegistered) return;
    if (runtime.getState().config.tools === false) return;
    toolsRegistered = true;
    registerVeniceTools(pi, runtime);
  };

  const restoreAndUpdate = async (ctx: any) => {
    runtime.restoreState(ctx);
    ensureToolsRegistered();
  };

  pi.on("session_start", async (event: any, ctx) => {
    await restoreAndUpdate(ctx);

    const reason = event?.reason;
    const shouldRefreshCatalog =
      reason === undefined || reason === "startup" || reason === "reload";

    if (!shouldRefreshCatalog || isOfflineMode()) return;

    try {
      await runtime.refreshModels(ctx, true);
    } catch (error: any) {
      runtime.setState({
        ...runtime.getState(),
        config: {
          ...runtime.getState().config,
          lastRefreshStatus: "error",
          lastError: error?.message ?? String(error),
        },
      });
      runtime.saveState();
      runtime.updateStatus(ctx);
      notify(
        ctx,
        `Venice model refresh failed: ${runtime.getState().config.lastError}`,
        "error",
      );
    }
  });

  pi.on("session_tree", async (_event, ctx) => {
    await restoreAndUpdate(ctx);
  });
}

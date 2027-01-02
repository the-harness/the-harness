import { defineSetup, inject, useServices } from "@harness/di";
import { SessionRuntimeManager } from "@harness/session-runtime";
import { SubagentService } from "./index.ts";

// Call after chat session setup.
export const useSubagentSetupHook = defineSetup(() => {
  inject(SessionRuntimeManager).hooks.setup.use((_, next) => {
    useServices([SubagentService]);
    next();
  });
});

import { defineSetup, inject, useServices } from "@harness/di";
import { SessionManager } from "@harness/session-manager";
import { SubagentService } from "./index.ts";

// Call after chat session setup.
export const useSubagentSetupHook = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    useServices([SubagentService]);
    next();
  });
});

import { useAccessGuard } from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import { SessionReadCapability } from "@harness/session-manager/access";
import { StateSyncServerService } from "@harness/state-sync";
import { ContextUsageStateSyncContract } from "./contract.ts";
import { ContextUsageService } from "./index.ts";

export const useContextUsage = defineSetup(() => {
  const contextUsage = inject(ContextUsageService);
  inject(ModelInput).hooks.build.use(async (window, next) => {
    const messages = await next(window);
    contextUsage.record(messages);
    return messages;
  });
});

export const useContextUsageStateSyncHandlers = defineSetup(() => {
  const contextUsage = inject(ContextUsageService);
  useAccessGuard(ContextUsageStateSyncContract.endpoints.usage.readRoute, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(ContextUsageStateSyncContract, {
    usage: () => contextUsage.usage,
  });
});

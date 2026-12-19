import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ContextInjectionService } from "./index.ts";

export const useContextInjectionSeedHook = defineSetup(() => {
  const service = inject(ContextInjectionService);
  const context = inject(Context);
  inject(AgentLoop).hooks.prepareMessages.use((history, next) => {
    if (context.length === 0) {
      const seeded = service.seedInitialBatch(context.pending);
      context.pending.splice(0, context.pending.length, ...seeded);
    }
    return next(history);
  });
});

export const useContextInjectionUpdateHook = defineSetup(() => {
  const service = inject(ContextInjectionService);
  const context = inject(Context);
  inject(AgentLoop).hooks.prepareMessages.use((history, next) => {
    const appended = service.collectUpdates(history, context.pending);
    if (appended.length > 0) {
      context.pending.push(...appended);
    }
    return next();
  });
});

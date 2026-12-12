import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ContextInjectionService } from "./index.ts";

export const useContextInjectionSeedHook = defineSetup(() => {
  const service = inject(ContextInjectionService);
  const context = inject(Context);
  context.hooks.batch.use((messages, next) => {
    if (context.pending.index > 0) return next(messages);
    return next(service.seedInitialBatch(messages));
  });
});

export const useContextInjectionUpdateHook = defineSetup(() => {
  const service = inject(ContextInjectionService);
  const context = inject(Context);
  inject(AgentLoop).hooks.batchMessages.use((history, next) => {
    const appended = service.collectUpdates(history, context.pending.messages);
    if (appended.length > 0) {
      context.pending.messages.push(...appended);
    }
    return next();
  });
});

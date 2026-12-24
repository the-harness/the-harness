import { useAccessGuard } from "@harness/access";
import { AgentLoop, isInFlightDraft } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import type { Message } from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { SessionReadCapability } from "@harness/session-manager/access";
import { StateSyncServerService } from "@harness/state-sync";
import { watch } from "reactivity";
import { ContextUsageStateSyncContract } from "./contract.ts";
import { ContextUsageService } from "./index.ts";

export const useContextUsage = defineSetup(() => {
  const contextUsage = inject(ContextUsageService);
  const context = inject(Context);
  const modelSelection = optionalInject(ModelSelectionService);
  const loop = optionalInject(AgentLoop);

  let lastActiveMessages: readonly Message[] | undefined;

  watch(
    () => [context.length, context.head, [...context.pending], modelSelection?.model] as const,
    ([length], prev) => {
      const prevLength = prev?.[0];
      if (prevLength !== undefined && length < prevLength) {
        lastActiveMessages = undefined;
      }
      contextUsage.refresh();
    },
    { immediate: true },
  );

  loop?.hooks.prepareMessages.use(async (history, next) => {
    const messages = await next(history);
    lastActiveMessages = messages;
    contextUsage.refresh(messages);
    return messages;
  });

  loop?.hooks.handleOutput.use(async (input, next) => {
    const result = await next(input);
    if (lastActiveMessages !== undefined) {
      lastActiveMessages = [...lastActiveMessages, input.response.message];
      contextUsage.refresh([
        ...lastActiveMessages,
        ...context.pending.filter((message) => !isInFlightDraft(message)),
      ]);
    } else {
      contextUsage.refresh();
    }
    return result;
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

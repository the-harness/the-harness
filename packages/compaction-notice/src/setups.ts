import { useAccessGuard } from "@harness/access";
import { AgentLoop } from "@harness/agent-loop";
import { ChatTranscriptService } from "@harness/chat-transcript";
import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { SessionReadCapability } from "@harness/session-manager/access";
import { StateSyncServerService } from "@harness/state-sync";
import { CompactionNoticeStateSyncContract } from "./contract.ts";
import { CompactionNoticeMessage, CompactionNoticeService } from "./index.ts";

export const useCompactionNotice = defineSetup(() => {
  if (optionalInject(ChatTranscriptService) === undefined) return;
  useServices([CompactionNoticeService]);
  const notice = inject(CompactionNoticeService);
  useAccessGuard(CompactionNoticeStateSyncContract.endpoints.status.readRoute, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(CompactionNoticeStateSyncContract, {
    status: () => notice.status,
  });
  const loop = optionalInject(AgentLoop);
  loop?.hooks.constructMessages.use(async (input, next) => {
    if (!input.readOnly) {
      notice.clearFailure();
    }
    const nextHandler = await next(input);
    return async (entry) => {
      if (entry.message instanceof CompactionNoticeMessage) return;
      return nextHandler(entry);
    };
  });
  loop?.hooks.prepareMessages.use(async (history, next) =>
    (await next(history)).filter((message) => !(message instanceof CompactionNoticeMessage)),
  );
});

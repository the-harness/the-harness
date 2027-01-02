import { useAccessGuard } from "@harness/access";
import { ChatTranscriptService } from "@harness/chat-transcript";
import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { ModelInput } from "@harness/model-input";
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
  optionalInject(ModelInput)?.hooks.build.use(async (window, next) =>
    (await next(window)).filter((message) => !(message instanceof CompactionNoticeMessage)),
  );
});

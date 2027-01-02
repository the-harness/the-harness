import { ChatMessageSlot, ChatTranscriptTailSlot } from "@harness/chat-transcript/ui";
import {
  defineSetup,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
} from "@harness/di";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import CompactionNoticeView from "./components/CompactionNoticeView.vue";
import CompactionTailView from "./components/CompactionTailView.vue";
import { UiCompactionNoticeService } from "./service.ts";

export const useCompactionNoticeWorkbench = defineSetup(() => {
  ChatMessageSlot.use(CompactionNoticeView);
  ChatTranscriptTailSlot.use(CompactionTailView);
  const chatManager = optionalInject(UiChatManagerService);
  const drafts = optionalInject(UiSessionDraftService);
  chatManager?.hooks.setupChat.use(({ sessionId }, next) => {
    useSetup(() => {
      if (trackSetupDependency(() => drafts?.isDraft(sessionId) === true)) return;
      useServices([UiCompactionNoticeService]);
    });
    next();
  });
});

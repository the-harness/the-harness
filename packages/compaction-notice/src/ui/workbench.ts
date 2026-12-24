import { ChatMessageSlot, ChatTranscriptTailSlot } from "@harness/chat-transcript/ui";
import {
  defineSetup,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
} from "@harness/di";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import CompactionNoticeView from "./components/CompactionNoticeView.vue";
import CompactionTailView from "./components/CompactionTailView.vue";
import { UiCompactionNoticeService } from "./service.ts";

export const useCompactionNoticeWorkbench = defineSetup(() => {
  ChatMessageSlot.use(CompactionNoticeView);
  ChatTranscriptTailSlot.use(CompactionTailView);
  const chatManager = optionalInject(UiChatManagerService);
  const sessions = optionalInject(UiSessionManagerService);
  chatManager?.hooks.setupChat.use(({ sessionId }, next) => {
    useSetup(() => {
      if (sessions) {
        const draft = trackSetupDependency(() => {
          const session = sessions.sessions.value.find((item) => item.id === sessionId);
          return !session || session.draft === true;
        });
        if (draft) return;
      }
      useServices([UiCompactionNoticeService]);
    });
    next();
  });
});

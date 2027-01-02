import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import {
  defineSetup,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
} from "@harness/di";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import ContextUsageSlot from "./components/ContextUsageSlot.vue";
import { UiContextUsageService } from "./service.ts";

export const useContextUsageSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(ContextUsageSlot);
  const chatManager = optionalInject(UiChatManagerService);
  const drafts = optionalInject(UiSessionDraftService);
  chatManager?.hooks.setupChat.use(({ sessionId }, next) => {
    useSetup(() => {
      if (trackSetupDependency(() => drafts?.isDraft(sessionId) === true)) return;
      useServices([UiContextUsageService]);
    });
    next();
  });
});

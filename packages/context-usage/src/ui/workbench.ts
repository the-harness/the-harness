import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import {
  defineSetup,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
} from "@harness/di";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import ContextUsageSlot from "./components/ContextUsageSlot.vue";
import { UiContextUsageService } from "./service.ts";

export const useContextUsageSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(ContextUsageSlot);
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
      useServices([UiContextUsageService]);
    });
    next();
  });
});

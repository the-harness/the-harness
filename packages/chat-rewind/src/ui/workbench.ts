import { ChatPromptActionsSlot } from "@harness/chat-transcript/ui";
import { defineSetup, inject, optionalInject, trackSetupDependency, useSetup } from "@harness/di";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatMenuService } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiChatRewindService } from "./index.ts";
import RewindPromptButton from "./RewindPromptButton.vue";

export const useChatRewindPromptButton = defineSetup(() => {
  ChatPromptActionsSlot.use(RewindPromptButton);
});

export const useChatRewindPromptMenu = defineSetup(() => {
  const chatMenu = optionalInject(UiChatMenuService);
  if (!chatMenu) return;
  const chatRewind = inject(UiChatRewindService);
  chatMenu.menu.groups.prompt.use((params, next) =>
    chatRewind.buildPromptMenuItems(params, next()),
  );
});

export const useChatRewindChatSetup = defineSetup(() => {
  const chatRewind = inject(UiChatRewindService);
  const sessions = optionalInject(UiSessionManagerService);
  inject(UiChatManagerService).hooks.setupChat.use((chat, next) => {
    if (sessions) {
      // Mirrors the backend, which registers chat-rewind state-sync only for non-draft sessions.
      useSetup(() => {
        const draft = trackSetupDependency(() => {
          const session = sessions.sessions.value.find((item) => item.id === chat.sessionId);
          return !session || session.draft === true;
        });
        if (draft) return;
        chatRewind.registerForChat(chat.sessionId);
      });
    } else {
      chatRewind.registerForChat(chat.sessionId);
    }
    next();
  });
});

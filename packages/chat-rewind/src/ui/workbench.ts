import { ChatPromptActionsSlot } from "@harness/chat-transcript/ui";
import { defineSetup, inject, optionalInject } from "@harness/di";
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
  inject(UiChatManagerService).hooks.setupChat.use((chat, next) => {
    chatRewind.registerForChat(chat.sessionId);
    next();
  });
});

import { ChatPromptActionsSlot } from "@harness/chat-transcript/ui";
import { defineSetup, inject, optionalInject, trackSetupDependency, useSetup } from "@harness/di";
import { UiSessionDraftService } from "@harness/session-draft/ui";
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
  const drafts = optionalInject(UiSessionDraftService);
  inject(UiChatManagerService).hooks.setupChat.use((chat, next) => {
    next();
    useSetup(() => {
      if (trackSetupDependency(() => drafts?.isDraft(chat.sessionId) === true)) return;
      chatRewind.registerForChat(chat.sessionId);
    });
  });
});

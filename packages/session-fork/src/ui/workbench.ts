import { ChatTurnActionsSlot } from "@harness/chat-transcript/ui";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiChatMenuService } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import ForkTurnButton from "./ForkTurnButton.vue";
import { UiSessionForkService } from "./index.ts";

export const useSessionForkTurnButton = defineSetup(() => {
  ChatTurnActionsSlot.use(ForkTurnButton);
});

export const useSessionForkPromptMenu = defineSetup(() => {
  const chatMenu = optionalInject(UiChatMenuService);
  if (!chatMenu) return;
  const sessionFork = inject(UiSessionForkService);
  chatMenu.menu.groups.prompt.use((params, next) =>
    sessionFork.buildPromptMenuItems(params, next()),
  );
});

export const useSessionForkTurnMenu = defineSetup(() => {
  const chatMenu = optionalInject(UiChatMenuService);
  if (!chatMenu) return;
  const sessionFork = inject(UiSessionForkService);
  chatMenu.menu.groups.turn.use((params, next) =>
    sessionFork.buildTurnMenuItems(params, next()),
  );
});

export const useSessionForkChatSetup = defineSetup(() => {
  const sessionFork = inject(UiSessionForkService);
  inject(UiChatManagerService).hooks.setupChat.use((chat, next) => {
    sessionFork.registerForChat(chat.sessionId);
    next();
  });
});

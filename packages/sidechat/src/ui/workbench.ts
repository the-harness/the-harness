import { ChatTurnActionsSlot } from "@harness/chat-transcript/ui";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiChatMenuService } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { SessionOriginField, UiSessionsService } from "@harness/ui-sessions";
import { SidechatOrigin } from "../types.ts";
import { UiSidechatService } from "./index.ts";
import SidechatTurnButton from "./SidechatTurnButton.vue";

export const useSidechatTurnButton = defineSetup(() => {
  ChatTurnActionsSlot.use(SidechatTurnButton);
});

export const useSidechatSessionLabelHook = defineSetup(() => {
  inject(UiSessionsService).hooks.label.use((digest, next) =>
    digest.get(SessionOriginField) instanceof SidechatOrigin ? "Side chat" : next(),
  );
});

export const useSidechatSessionOpenHook = defineSetup(() => {
  const sidechat = inject(UiSidechatService);
  inject(UiSessionsService).hooks.open.use((session, next) =>
    sidechat.openSession(session) ? true : next(),
  );
});

export const useSidechatSessionOpenTabHook = defineSetup(() => {
  const sidechat = inject(UiSidechatService);
  inject(UiSessionsService).hooks.openTab.use((session, next) =>
    sidechat.openSession(session) ? true : next(),
  );
});

export const useSidechatPromptMenu = defineSetup(() => {
  const chatMenu = optionalInject(UiChatMenuService);
  if (!chatMenu) return;
  const sidechat = inject(UiSidechatService);
  chatMenu.menu.groups.prompt.use((params, next) =>
    sidechat.buildPromptMenuItems(params, next()),
  );
});

export const useSidechatTurnMenu = defineSetup(() => {
  const chatMenu = optionalInject(UiChatMenuService);
  if (!chatMenu) return;
  const sidechat = inject(UiSidechatService);
  chatMenu.menu.groups.turn.use((params, next) =>
    sidechat.buildTurnMenuItems(params, next()),
  );
});

export const useSidechatChatSetup = defineSetup(() => {
  const sidechat = inject(UiSidechatService);
  inject(UiChatManagerService).hooks.setupChat.use((chat, next) => {
    sidechat.registerForChat(chat.sessionId);
    next();
  });
});

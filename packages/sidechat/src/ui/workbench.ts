import { ChatTurnActionsSlot } from "@harness/chat-transcript/ui";
import { defineSetup, inject, optionalInject, useSetup } from "@harness/di";
import { SessionOriginField, UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatMenuService } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { SidechatOrigin } from "../types.ts";
import { UiSidechatService } from "./index.ts";
import SidechatTurnButton from "./SidechatTurnButton.vue";

export const useSidechatTurnButton = defineSetup(() => {
  ChatTurnActionsSlot.use(SidechatTurnButton);
});

export const useSidechatSessionLabelHook = defineSetup(() => {
  inject(UiSessionDigestService).hooks.label.use((digest, next) =>
    digest.get(SessionOriginField) instanceof SidechatOrigin ? "Side chat" : next(),
  );
});

export const useSidechatSessionOpenHook = defineSetup(() => {
  const sidechat = inject(UiSidechatService);
  inject(UiSessionManagerService).hooks.open.use((sessionId, next) =>
    sidechat.openSession(sessionId) ? true : next(),
  );
});

export const useSidechatSessionOpenTabHook = defineSetup(() => {
  const sidechat = inject(UiSidechatService);
  inject(UiSessionManagerService).hooks.openTab.use((sessionId, next) =>
    sidechat.openSession(sessionId) ? true : next(),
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
    useSetup(() => {
      sidechat.registerForChat(chat.sessionId);
    });
    next();
  });
});

// @unocss-include
import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import ConversationOutlinePanel from "./ConversationOutlinePanel.vue";
import { UiChatOutlineService } from "./ui.ts";

export const useConversationOutlinePanel = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  optionalInject(UiChatManagerService)?.hooks.setupChat.use(({ sessionId }) => {
    if (!sessions?.sessions.value.find((s) => s.id === sessionId)?.draft) {
      useServices([UiChatOutlineService]);
    }
  });
  inject(UiSecondarySidebarService).usePanel({
    id: "outline",
    title: "Outline",
    icon: "i-codicon-list-tree",
    component: ConversationOutlinePanel,
  });
});

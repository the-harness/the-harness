// @unocss-include
import { defineSetup, inject, optionalInject, trackSetupDependency, useServices, useSetup } from "@harness/di";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import ConversationOutlinePanel from "./ConversationOutlinePanel.vue";
import { UiChatOutlineService } from "./ui.ts";

export const useConversationOutlinePanel = defineSetup(() => {
  const drafts = optionalInject(UiSessionDraftService);
  optionalInject(UiChatManagerService)?.hooks.setupChat.use(({ sessionId }, next) => {
    useSetup(() => {
      if (trackSetupDependency(() => drafts?.isDraft(sessionId) === true)) return;
      useServices([UiChatOutlineService]);
    });
    next();
  });
  inject(UiSecondarySidebarService).usePanel({
    id: "outline",
    title: "Outline",
    icon: "i-codicon-list-tree",
    component: ConversationOutlinePanel,
  });
});

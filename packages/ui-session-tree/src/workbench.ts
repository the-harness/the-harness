// @unocss-include
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import SessionsPanel from "./SessionsPanel.vue";

export const useSessionsPanel = defineSetup(() => {
  const primarySidebar = inject(UiPrimarySidebarService);
  primarySidebar.usePanel({
    id: "sessions",
    title: "Sessions",
    icon: "i-codicon-comment-discussion",
    component: SessionsPanel,
  });
  optionalInject(UiCommandsService)?.useCommand(
    "show-conversations",
    () => primarySidebar.open("sessions"),
    {
      title: "Show Conversations",
      icon: "i-codicon-comment-discussion",
    },
  );
});

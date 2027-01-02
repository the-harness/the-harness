// @unocss-include
import {
  defineSetup,
  inject,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
} from "@harness/di";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import TrajectoryPanel from "./ui/TrajectoryPanel.vue";
import { UiTrajectoryService } from "./ui.ts";

export const useTrajectoryPanel = defineSetup(() => {
  const drafts = optionalInject(UiSessionDraftService);
  optionalInject(UiChatManagerService)?.hooks.setupChat.use(({ sessionId }, next) => {
    next();
    useSetup(() => {
      if (trackSetupDependency(() => drafts?.isDraft(sessionId) === true)) return;
      useServices([UiTrajectoryService]);
    });
  });
  inject(UiSecondarySidebarService).usePanel({
    id: "trajectory",
    title: "Trajectory",
    icon: "i-codicon-debug-stackframe-active",
    component: TrajectoryPanel,
  });
});

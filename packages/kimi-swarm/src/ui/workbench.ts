import { inject, useServices } from "@harness/di";
import { ChatToolCallSlot } from "@harness/ui-chat-transcript";
import { UiCommandsService } from "@harness/ui-commands";
import { ChatComposerToolbarRightSlot } from "@harness/ui-composer";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import KimiComposerContribution from "./components/KimiComposerContribution.vue";
import KimiToolCallContribution from "./components/KimiToolCallContribution.vue";
import SubagentInspectorTab from "./components/SubagentInspectorTab.vue";
import TasksPanel from "./components/TasksPanel.vue";
import { UiKimiSwarmService } from "./service.ts";
import { SubagentInspectorTabDescriptor } from "./tabs/SubagentInspectorTab.ts";

export function useKimiSwarmWorkbench(): void {
  useServices([UiKimiSwarmService]);
  const uiSwarm = inject(UiKimiSwarmService);
  const commands = inject(UiCommandsService);
  const workbench = inject(UiWorkbenchService);
  const tabs = inject(UiTabsService);

  tabs.useRenderer({
    descriptor: SubagentInspectorTabDescriptor,
    component: SubagentInspectorTab,
    icon: "i-codicon-hubot",
  });

  ChatToolCallSlot.use(KimiToolCallContribution);
  ChatComposerToolbarRightSlot.use(KimiComposerContribution);

  workbench.use({
    id: "harness.kimi-swarm",
    panels: [
      {
        id: "kimi-tasks",
        title: "Agent Tasks",
        icon: "i-codicon-tasklist",
        component: TasksPanel,
        location: "below",
      },
    ],
  });
  commands.useCommand("kimi.openTasks", () => uiSwarm.openTasksPanel(), {
    title: "Kimi: Open Agent Tasks",
    icon: "i-codicon-tasklist",
  });
  commands.useCommand(
    "kimi.toggleSwarm",
    () => {
      const s = uiSwarm.currentSession.value;
      if (!s) return;
      void s.setSwarmMode(!s.swarmMode.value.active);
    },
    {
      title: "Kimi: Toggle Agent Swarm Mode",
      icon: "i-codicon-hubot",
    },
  );
}

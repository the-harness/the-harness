import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { ChatToolCallSlot } from "@harness/chat-transcript/ui";
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import KimiComposerContribution from "./components/KimiComposerContribution.vue";
import KimiToolCallContribution from "./components/KimiToolCallContribution.vue";
import SubagentInspectorTab from "./components/SubagentInspectorTab.vue";
import TasksPanel from "./components/TasksPanel.vue";
import { UiKimiSwarmService } from "./service.ts";
import { SubagentInspectorTabDescriptor } from "./tabs/SubagentInspectorTab.ts";

export const useSubagentInspectorTab = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: SubagentInspectorTabDescriptor,
    component: SubagentInspectorTab,
    icon: "i-codicon-hubot",
  });
});

export const useKimiSwarmToolCallSlot = defineSetup(() => {
  ChatToolCallSlot.use(KimiToolCallContribution);
});

export const useKimiSwarmComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(KimiComposerContribution);
});

export const useKimiTasksPanel = defineSetup(() => {
  inject(UiWorkbenchService).use({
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
});

export const useKimiOpenTasksCommand = defineSetup(() => {
  const uiSwarm = inject(UiKimiSwarmService);
  inject(UiCommandsService).useCommand("kimi.openTasks", () => uiSwarm.openTasksPanel(), {
    title: "Kimi: Open Agent Tasks",
    icon: "i-codicon-tasklist",
  });
});

export const useKimiToggleSwarmCommand = defineSetup(() => {
  const uiSwarm = inject(UiKimiSwarmService);
  inject(UiCommandsService).useCommand("kimi.toggleSwarm", () => uiSwarm.toggleMode(), {
    title: "Kimi: Toggle Agent Swarm Mode",
    icon: "i-codicon-hubot",
  });
});

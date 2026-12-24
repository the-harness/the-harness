import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { ChatToolCallSlot } from "@harness/chat-transcript/ui";
import { createDescriptor, defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiCommandsService } from "@harness/ui-commands";
import { UiPanelService } from "@harness/ui-panel";
import { UiTabsService } from "@harness/ui-tabs";
import KimiComposerContribution from "./components/KimiComposerContribution.vue";
import KimiToolCallContribution from "./components/KimiToolCallContribution.vue";
import SubagentInspectorTab from "./components/SubagentInspectorTab.vue";
import TasksPanel from "./components/TasksPanel.vue";
import { UiKimiSwarmService, UiKimiSwarmSessionService } from "./service.ts";
import { SubagentInspectorTabDescriptor } from "./tabs/SubagentInspectorTab.ts";

const registeredChatManagers = new WeakSet<UiChatManagerService>();

function ensureSwarmChatService(chatManager: UiChatManagerService | undefined): void {
  if (!chatManager || registeredChatManagers.has(chatManager)) return;
  registeredChatManagers.add(chatManager);
  chatManager.hooks.setupChat.use(({ sessionId }, next) => {
    useServices([createDescriptor(UiKimiSwarmSessionService, sessionId)]);
    next();
  });
}

export const useSubagentInspectorTab = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: SubagentInspectorTabDescriptor,
    component: SubagentInspectorTab,
    icon: "i-codicon-hubot",
  });
});

export const useKimiSwarmToolCallSlot = defineSetup(() => {
  ChatToolCallSlot.use(KimiToolCallContribution);
  ensureSwarmChatService(optionalInject(UiChatManagerService));
});

export const useKimiSwarmComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(KimiComposerContribution);
  ensureSwarmChatService(optionalInject(UiChatManagerService));
});

export const useKimiTasksPanel = defineSetup(() => {
  inject(UiPanelService).usePanel({
    id: "kimi-tasks",
    title: "Agent Tasks",
    icon: "i-codicon-tasklist",
    component: TasksPanel,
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

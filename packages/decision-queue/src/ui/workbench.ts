// @unocss-include
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { watchEffect } from "vue";
import { UiDecisionQueueService } from "./service.ts";

export const useDecisionQueueStatusBar = defineSetup(() => {
  const queue = inject(UiDecisionQueueService);
  const statusItem = inject(UiStatusBarService).useItem({
    id: "harness.decision-queue.factory",
    alignment: "right",
    priority: 65,
  });
  statusItem.name = "Factory Dashboard";
  statusItem.command = "factory.openDashboard";

  watchEffect(() => {
    const count = queue.pendingCount.value;
    statusItem.visible = true;
    if (count > 0) {
      statusItem.text = `$(bell-dot) Factory · ${count} pending`;
      statusItem.background = "warning";
      statusItem.tooltip = `Factory Dashboard\n${count} pending human ${count === 1 ? "decision" : "decisions"}`;
    } else {
      statusItem.text = "$(layers) Factory";
      statusItem.background = undefined;
      statusItem.tooltip = "Factory Dashboard\nNo pending decisions";
    }
  });
});

export const useDecisionQueueCommands = defineSetup(() => {
  const queue = inject(UiDecisionQueueService);
  inject(UiCommandsService).useCommand(
    "factory.openDashboard",
    () => {
      queue.openDialog();
    },
    {
      title: "Factory: Open Dashboard",
      icon: "i-codicon-layers",
    },
  );
});

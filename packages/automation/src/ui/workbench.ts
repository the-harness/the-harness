// @unocss-include
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { computed, watchEffect } from "vue";
import AutomationsPanel from "./AutomationsPanel.vue";
import { UiAutomationService } from "./index.ts";

export const useAutomationPanel = defineSetup(() => {
  const automation = inject(UiAutomationService);
  inject(UiPrimarySidebarService).usePanel({
    id: "automations",
    title: "Automations",
    icon: "i-codicon-circuit-board",
    component: AutomationsPanel,
    badge: computed(() => automation.activeRuns.value.length || undefined),
  });
});

export const useAutomationCommands = defineSetup(() => {
  const sidebar = inject(UiPrimarySidebarService);
  inject(UiCommandsService).useCommand(
    "automation.showPanel",
    () => {
      sidebar.open("automations");
    },
    {
      title: "Show Automations",
      icon: "i-codicon-circuit-board",
    },
  );
});

export const useAutomationStatusBar = defineSetup(() => {
  const automation = inject(UiAutomationService);
  const statusItem = inject(UiStatusBarService).useItem({
    id: "harness.automation.status",
    alignment: "right",
    priority: 55,
  });
  statusItem.name = "Automations";
  statusItem.command = "automation.showPanel";

  watchEffect(() => {
    const items = automation.items.value;
    const activeRuns = automation.activeRuns.value;
    const faultCount = items.filter(
      (item) => item.status === "faulted" || item.status === "load_error",
    ).length;

    statusItem.visible = true;
    if (faultCount > 0) {
      statusItem.text = `$(warning) Automations (!${faultCount})`;
      statusItem.kind = "warning";
      statusItem.tooltip = `${faultCount} automation(s) require attention`;
      return;
    }

    statusItem.kind = "default";
    if (activeRuns.length > 0) {
      statusItem.text = `$(sync~spin) Automations (${activeRuns.length})`;
      statusItem.tooltip = `${activeRuns.length} automation run(s) active`;
      return;
    }

    statusItem.text = `$(circuit-board) Automations`;
    statusItem.tooltip = `${items.length} automation(s) registered`;
  });
});

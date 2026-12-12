// @unocss-include
import { defineSetup, inject } from "@harness/di";
import { type StatusBarItem, UiStatusBarService } from "@harness/ui-status-bar";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { effectScope, watchEffect } from "vue";
import ChangesPanel from "./ChangesPanel.vue";
import { UiScmService } from "./index.ts";

export const useScmStatusBar = defineSetup(() => {
  const scm = inject(UiScmService);
  const statusBar = inject(UiStatusBarService);
  const statusScope = effectScope();
  const statusItems: StatusBarItem[] = [];
  watchEffect(() => {
    const provider = scm.providers.value.find((item) => item.selected) ?? scm.providers.value[0];
    const commands = provider?.statusBarCommands ?? [];
    commands.forEach((command, index) => {
      const item = statusItems[index] ?? statusScope.run(() =>
        statusBar.useItem({ alignment: "left", priority: 100 - index }))!;
      statusItems[index] = item;
      Object.assign(item, {
        text: command.title ?? "",
        tooltip: command.tooltip,
        command: command.command,
        visible: !!command.title,
      });
    });
    for (const item of statusItems.slice(commands.length)) item.visible = false;
  });
});

export const useScmChangesPanel = defineSetup(() => {
  inject(UiWorkbenchService).use({
    id: "harness.scm",
    panels: [
      {
        id: "changes",
        title: "Changes",
        icon: "i-codicon-source-control",
        component: ChangesPanel,
        location: "right",
        presentation: "view",
      },
    ],
  });
});

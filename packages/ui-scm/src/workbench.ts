// @unocss-include
import { defineSetup, inject } from "@harness/di";
import { type StatusBarItem, UiStatusBarService } from "@harness/ui-status-bar";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { effectScope, watchEffect } from "vue";
import ChangesPanel from "./ChangesPanel.vue";
import { UiScmService } from "./index.ts";

export const useScmStatusBar = defineSetup(() => {
  const workspaceManager = inject(UiWorkspaceManagerService);
  const statusBar = inject(UiStatusBarService);
  const statusScope = effectScope();
  const statusItems: StatusBarItem[] = [];
  watchEffect(() => {
    const current = workspaceManager.currentWorkspace.value;
    const scm = current ? workspaceManager.scope(current.id).getOptional(UiScmService) : undefined;
    const provider = scm
      ? (scm.providers.value.find((item) => item.selected) ?? scm.providers.value[0])
      : undefined;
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
  const workspaceManager = inject(UiWorkspaceManagerService);
  workspaceManager.hooks.setup.use(({ scope }, next) => {
    scope.provide(UiScmService);
    scope.setup(() => {
      inject(UiSecondarySidebarService).usePanel({
        id: "changes",
        title: "Changes",
        icon: "i-codicon-source-control",
        component: ChangesPanel,
      });
    });
    next();
  });
});

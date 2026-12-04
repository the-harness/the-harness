// @unocss-include
import { inject } from "@harness/di";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiSettingsService } from "@harness/ui-settings";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiSessionArchiveService } from "./ui.ts";
import ArchivedSessionsPanel from "./panels/ArchivedSessionsPanel.vue";

function collectTreeIds(root: { readonly id: string; readonly children?: readonly any[] }): string[] {
  const ids = [root.id];
  for (const child of root.children ?? []) {
    ids.push(...collectTreeIds(child));
  }
  return ids;
}

export function useSessionArchiveWorkbench(): void {
  const workbench = inject(UiWorkbenchService);
  const settings = inject(UiSettingsService);
  const sessions = inject(UiSessionsService);
  const archiveService = inject(UiSessionArchiveService);
  const notifications = inject(UiNotificationService);
  const tabs = inject(UiTabsService);

  settings.use({
    id: "archived",
    label: "Archived Conversations",
    display: "exclusive",
    search: false,
    component: ArchivedSessionsPanel,
  });

  workbench.manageMenu.groups.settings.use((_context, next) => [
    ...next(),
    new MenuAction({
      id: "archived-conversations",
      label: "Archived Conversations",
      run: () => settings.open("archived"),
    }),
  ]);

  sessions.menu.groups.actions.use((context, next) => {
    const base = next();
    const node = context.node;
    if (!node || node.id.startsWith("workspace:")) return base;
    return [
      ...base,
      new MenuAction({
        id: "archive",
        label: "Archive conversation…",
        icon: "i-codicon-archive",
        run: async () => {
          const hasChildren = Boolean(node.children?.length);
          const detail = hasChildren
            ? "This conversation and its child conversations will be moved to Archived Conversations. Any active run will be stopped."
            : "This conversation will be moved to Archived Conversations. Any active run will be stopped.";
          const choice = await notifications.showMessage({
            modal: true,
            severity: "warning",
            message: `Archive “${node.label}”?`,
            detail,
            actions: ["Archive", "Cancel"],
            cancelAction: 1,
          });
          if (choice !== 0) return;
          const keys = new Set(collectTreeIds(node).map((id) => `chat:${id}`));
          for (const tab of tabs.tabs.values()) {
            if (keys.has(tab.descriptor.key)) tabs.close(tab.tabId);
          }
          archiveService.archive(node.id);
        },
      }),
    ];
  });
}

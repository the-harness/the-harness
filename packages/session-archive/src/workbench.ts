import { defineSetup, inject } from "@harness/di";
import { MenuAction } from "@harness/ui-menu";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiSettingsService } from "@harness/ui-settings";
import { UiWorkbenchService } from "@harness/ui-workbench";
import ArchivedSessionsPanel from "./panels/ArchivedSessionsPanel.vue";
import { UiSessionArchiveService } from "./ui.ts";

export const useSessionArchiveSettingsSection = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "archived",
    label: "Archived Conversations",
    display: "exclusive",
    search: false,
    component: ArchivedSessionsPanel,
  });
});

export const useSessionArchiveManageMenu = defineSetup(() => {
  const settings = inject(UiSettingsService);
  inject(UiWorkbenchService).manageMenu.groups.settings.use((_context, next) => [
    ...next(),
    new MenuAction({
      id: "archived-conversations",
      label: "Archived Conversations",
      run: () => settings.open("archived"),
    }),
  ]);
});

export const useSessionArchiveSessionMenu = defineSetup(() => {
  const sessions = inject(UiSessionsService);
  const archiveService = inject(UiSessionArchiveService);
  sessions.menu.groups.actions.use((context, next) =>
    archiveService.buildMenuItems(context.node, next()),
  );
});

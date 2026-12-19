import { defineSetup, inject } from "@harness/di";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSettingsService } from "@harness/ui-settings";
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

export const useSessionArchiveSessionMenu = defineSetup(() => {
  const sessions = inject(UiSessionManagerService);
  const archiveService = inject(UiSessionArchiveService);
  sessions.menu.groups.actions.use((context, next) =>
    archiveService.buildMenuItems(context.node, next()),
  );
});

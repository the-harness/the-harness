// @unocss-include
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import {
  createOpenFolderWorkspaceAction,
  createWorkspaceFromPicker,
  resolveWorkspacePrimaryView,
} from "./workspaceActions.ts";

export const useWorkspacePrimaryView = defineSetup(() => {
  const tabs = inject(UiTabsService);
  const workspaces = inject(UiWorkspaceManagerService);
  const launcher = inject(UiSessionLauncherService);
  tabs.hooks.primaryView.use(
    (target, next) => resolveWorkspacePrimaryView(target, workspaces, launcher, tabs) ?? next(),
  );
});

export const useCreateWorkspaceCommand = defineSetup(() => {
  const filePicker = inject(UiFilePickerService);
  const tabs = inject(UiTabsService);
  const workspaces = inject(UiWorkspaceManagerService);
  const commands = inject(UiCommandsService);
  commands.useCommand(
    "create-workspace",
    () =>
      createWorkspaceFromPicker(filePicker, tabs, workspaces, {
        onRemote: commands.has("add-remote-workspace")
          ? () => commands.execute("add-remote-workspace")
          : undefined,
      }),
    { title: "Create Workspace", icon: "i-codicon-folder-library" },
  );
});

export const useSessionsPanelCreateWorkspaceAction = defineSetup(() => {
  const commands = inject(UiCommandsService);
  const action = createOpenFolderWorkspaceAction(
    inject(UiFilePickerService),
    inject(UiTabsService),
    inject(UiWorkspaceManagerService),
    {
      onRemote: () => {
        if (commands.has("add-remote-workspace")) return commands.execute("add-remote-workspace");
      },
    },
  );
  inject(UiPrimarySidebarService).hooks.titleActions.use((panelId, next) =>
    panelId === "sessions" ? [action, ...next()] : next(),
  );
});

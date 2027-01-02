// @unocss-include
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { watchEffect } from "vue";
import WorkspacePanel from "./panels/WorkspacePanel.vue";
import {
  createOpenFolderWorkspaceAction,
  createWorkspaceFromPicker,
  createWorkspaceTitleActions,
  openWorkspaceConfig,
  WorkspaceTabDescriptor,
} from "./workspaceActions.ts";

export const useWorkspacePrimaryView = defineSetup(() => {
  const tabs = inject(UiTabsService);
  const workspaces = inject(UiWorkspaceManagerService);
  const launcher = inject(UiSessionLauncherService);
  tabs.useRenderer({
    descriptor: WorkspaceTabDescriptor,
    component: WorkspacePanel,
    icon: (descriptor) =>
      workspaces.getRemoteInfo(descriptor.workspaceId)
        ? "i-codicon-vm-connect"
        : "i-codicon-folder-library",
  });
  tabs.hooks.titleActions.use((descriptor, next) =>
    descriptor instanceof WorkspaceTabDescriptor
      ? [...createWorkspaceTitleActions(descriptor.workspaceId, workspaces, launcher, tabs), ...next()]
      : next(),
  );
  workspaces.hooks.open.use((workspaceId, next) => {
    if (next() === true) return true;
    openWorkspaceConfig(tabs, workspaces, { id: workspaceId });
    return true;
  });
  watchEffect(() => {
    for (const tab of tabs.tabs.values()) {
      if (!(tab.descriptor instanceof WorkspaceTabDescriptor)) continue;
      const name = workspaces.getWorkspace(tab.descriptor.workspaceId)?.name;
      if (name) tab.title = name;
    }
  });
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

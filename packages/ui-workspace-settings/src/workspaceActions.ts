import { brand } from "@harness/brand";
import type { UiFilePickerService } from "@harness/ui-file-picker";
import type { UiSessionLauncherService } from "@harness/ui-session-launcher";
import type { PrimaryViewTarget, UiTabsService } from "@harness/ui-tabs";
import type { UiWorkspaceManagerService, Workspace } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import WorkspacePanel from "./panels/WorkspacePanel.vue";

export function openWorkspaceConfig(
  tabs: UiTabsService,
  workspaceService: UiWorkspaceManagerService,
  workspace: { id: WorkspaceId },
): void {
  workspaceService.activeWorkspaceId.value = workspace.id;
  tabs.openPrimary("workspace", workspace.id);
}

export async function createWorkspaceFromPicker(
  filePicker: UiFilePickerService,
  tabs: UiTabsService,
  workspaces: UiWorkspaceManagerService,
  options?: { readonly onRemote?: () => void | Promise<void> },
): Promise<Workspace | undefined> {
  const folders = await filePicker.pickOpen({
    mode: "directory",
    multiple: true,
    title: "Create Workspace",
    confirmLabel: "Create Workspace",
    headerActions: options?.onRemote
      ? [
          {
            id: "add-remote-workspace",
            icon: "i-codicon-remote",
            title: "Add Remote Workspace...",
            run: options.onRemote,
          },
        ]
      : undefined,
  });
  if (!folders?.length) return undefined;
  const name = folders[0]!.basename;
  const workspace = workspaces.createWorkspace({ name, folders });
  openWorkspaceConfig(tabs, workspaces, workspace);
  return workspace;
}

export function resolveWorkspacePrimaryView(
  target: PrimaryViewTarget | undefined,
  workspaces: UiWorkspaceManagerService,
  launcher: UiSessionLauncherService,
  tabs: UiTabsService,
) {
  if (target?.kind !== "workspace" || !target.id) return undefined;
  const workspace = workspaces.getWorkspace(brand<WorkspaceId>(target.id));
  if (!workspace) return undefined;
  return {
    title: workspace.name,
    icon: workspaces.getRemoteInfo(workspace.id)
      ? "i-codicon-vm-connect"
      : "i-codicon-folder-library",
    component: WorkspacePanel,
    titleActions: [
      {
        id: "workspace-new-session",
        title: "New conversation in workspace",
        icon: "i-codicon-add",
        run: () => {
          launcher.openDraft(workspace.id);
        },
      },
      {
        id: "workspace-duplicate",
        title: "Duplicate workspace",
        icon: "i-codicon-copy",
        run: () => {
          const copy = workspaces.duplicateWorkspace(workspace.id);
          if (copy) openWorkspaceConfig(tabs, workspaces, copy);
        },
      },
    ],
  };
}

export function createOpenFolderWorkspaceAction(
  filePicker: UiFilePickerService,
  tabs: UiTabsService,
  workspaces: UiWorkspaceManagerService,
  options?: { readonly onRemote?: () => void | Promise<void> },
) {
  return {
    id: "open-folder-as-workspace",
    title: "Create workspace",
    icon: "i-codicon-new-folder text-[14px]",
    run: () => createWorkspaceFromPicker(filePicker, tabs, workspaces, options),
  };
}

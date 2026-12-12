import { brand } from "@harness/brand";
import type { UiGatewayService } from "@harness/gateway/ui";
import type { SshHarnessRpcContract } from "@harness/harness-ssh/contract";
import type { ClientFor } from "@harness/rpc";
import type { UiFilePickerService } from "@harness/ui-file-picker";
import type { UiNotificationService } from "@harness/ui-notifications";
import type { UiQuickInputService } from "@harness/ui-quick-input";
import type { UiSessionLauncherService } from "@harness/ui-session-launcher";
import type { PrimaryTarget, UiWorkbenchService } from "@harness/ui-workbench";
import type { UiWorkspaceService, Workspace } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import WorkspacePanel from "./panels/WorkspacePanel.vue";
import { addRemoteWorkspaceFromInput } from "./remoteWorkspace.ts";

export function openWorkspaceConfig(
  workbench: UiWorkbenchService,
  workspaceService: UiWorkspaceService,
  workspace: { id: WorkspaceId },
): void {
  workspaceService.activeWorkspaceId.value = workspace.id;
  workbench.openPrimary("workspace", workspace.id);
}

export async function createWorkspaceFromPicker(
  filePicker: UiFilePickerService,
  workbench: UiWorkbenchService,
  workspaces: UiWorkspaceService,
): Promise<Workspace | undefined> {
  const folders = await filePicker.pickOpen({
    mode: "directory",
    multiple: true,
    title: "Create Workspace",
    initialPath: workspaces.defaultPickerPath(),
    confirmLabel: "Create Workspace",
  });
  if (!folders?.length) return undefined;
  const first = folders[0]!;
  const name =
    first
      .split(/[\\/]/)
      .filter((part) => part.length > 0)
      .at(-1) ?? first;
  const workspace = workspaces.createWorkspace({ name, folders });
  openWorkspaceConfig(workbench, workspaces, workspace);
  return workspace;
}

export function resolveWorkspacePrimaryView(
  target: PrimaryTarget | undefined,
  workspaces: UiWorkspaceService,
  launcher: UiSessionLauncherService,
  workbench: UiWorkbenchService,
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
          if (copy) openWorkspaceConfig(workbench, workspaces, copy);
        },
      },
    ],
  };
}

export function createAddRemoteWorkspaceAction(
  quickInput: UiQuickInputService,
  sshRpc: ClientFor<typeof SshHarnessRpcContract>,
  gateway: UiGatewayService,
  notifications: UiNotificationService,
  filePicker: UiFilePickerService,
  workspaces: UiWorkspaceService,
  workbench: UiWorkbenchService,
) {
  return {
    id: "add-remote-workspace-action",
    title: "Add remote workspace",
    icon: "i-codicon-remote text-[14px]",
    run: () =>
      addRemoteWorkspaceFromInput(
        quickInput,
        sshRpc,
        gateway,
        notifications,
        filePicker,
        workspaces,
        workbench,
      ),
  };
}

export function createOpenFolderWorkspaceAction(
  filePicker: UiFilePickerService,
  workbench: UiWorkbenchService,
  workspaces: UiWorkspaceService,
) {
  return {
    id: "open-folder-as-workspace",
    title: "Create workspace",
    icon: "i-codicon-new-folder text-[14px]",
    run: () => createWorkspaceFromPicker(filePicker, workbench, workspaces),
  };
}

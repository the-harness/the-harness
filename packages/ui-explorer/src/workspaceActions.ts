import type { UiFilePickerService } from "@harness/ui-file-picker";
import type { UiWorkbenchService } from "@harness/ui-workbench";
import type { UiWorkspaceService, Workspace } from "@harness/ui-workspace";

export function openWorkspaceConfig(
  workbench: UiWorkbenchService,
  workspaceService: UiWorkspaceService,
  workspace: { id: string },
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

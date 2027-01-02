import type { UiFilePickerService } from "@harness/ui-file-picker";
import type { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { TabDescriptor, type UiTabsService } from "@harness/ui-tabs";
import type { UiWorkspaceManagerService, Workspace } from "@harness/ui-workspace";
import { variant } from "@harness/variants";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";

const MAIN_PRIMARY_TAB_ID = "primary";

@variant("core:web:workspace-tab")
export class WorkspaceTabDescriptor extends TabDescriptor.withFields({
  workspaceId: z.custom<WorkspaceId>((v) => typeof v === "string"),
  title: z.string().optional(),
}) {
  get key(): string {
    return `workspace:${this.workspaceId}`;
  }

  get defaultTitle(): string {
    return this.title ?? "Workspace";
  }
}

export function openWorkspaceConfig(
  tabs: UiTabsService,
  workspaceService: UiWorkspaceManagerService,
  workspace: { id: WorkspaceId },
): void {
  workspaceService.activeWorkspaceId.value = workspace.id;
  const resolved = workspaceService.getWorkspace(workspace.id);
  tabs.openPrimary(
    MAIN_PRIMARY_TAB_ID,
    WorkspaceTabDescriptor.create({
      workspaceId: workspace.id,
      title: resolved?.name,
    }),
  );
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

export function createWorkspaceTitleActions(
  workspaceId: WorkspaceId,
  workspaces: UiWorkspaceManagerService,
  launcher: UiSessionLauncherService,
  tabs: UiTabsService,
) {
  return [
    {
      id: "workspace-new-session",
      title: "New conversation in workspace",
      icon: "i-codicon-add",
      run: () => {
        launcher.openDraft(workspaceId);
      },
    },
    {
      id: "workspace-duplicate",
      title: "Duplicate workspace",
      icon: "i-codicon-copy",
      run: () => {
        const copy = workspaces.duplicateWorkspace(workspaceId);
        if (copy) openWorkspaceConfig(tabs, workspaces, copy);
      },
    },
  ];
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

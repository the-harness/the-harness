import { UiWorkspaceService, type WorkspaceId } from "@harness/ui-workspace";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

export async function create(root: string) {
  const workspace = appScope().get(UiWorkspaceService);
  while (!workspace.synced.value) await new Promise((resolve) => setTimeout(resolve, 20));
  const previousWorkspaceId = workspace.activeWorkspaceId.value;
  const created = workspace.createWorkspace({ name: "Action target review", folders: [root] });
  await workspace.getRoot(root).loadDir();
  appScope().get(UiWorkbenchService).open("files");
  return { workspaceId: created.id, previousWorkspaceId };
}

export async function refresh(root: string) {
  await appScope().get(UiWorkspaceService).getRoot(root).loadDir("", true);
}

export function remove(created: { workspaceId: WorkspaceId; previousWorkspaceId: WorkspaceId }) {
  const workspace = appScope().get(UiWorkspaceService);
  workspace.activeWorkspaceId.value = created.previousWorkspaceId;
  workspace.removeWorkspace(created.workspaceId);
}

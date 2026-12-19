import { UiWorkspaceService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export async function create(root: string) {
  const workspace = appScope().get(UiWorkspaceService);
  while (!workspace.synced.value) await new Promise((resolve) => setTimeout(resolve, 20));
  const rootPath = await resolveAppOsPath(root);
  const previousWorkspaceId = workspace.activeWorkspaceId.value;
  const created = workspace.createWorkspace({ name: "Action target review", folders: [rootPath] });
  await workspace.getRoot(rootPath).loadDir();
  appScope().get(UiSecondarySidebarService).open("files");
  return { workspaceId: created.id, previousWorkspaceId };
}

export async function refresh(root: string) {
  await appScope().get(UiWorkspaceService).getRoot(await resolveAppOsPath(root)).loadDir("", true);
}

export function remove(created: { workspaceId: WorkspaceId; previousWorkspaceId: WorkspaceId }) {
  const workspace = appScope().get(UiWorkspaceService);
  workspace.activeWorkspaceId.value = created.previousWorkspaceId;
  workspace.removeWorkspace(created.workspaceId);
}

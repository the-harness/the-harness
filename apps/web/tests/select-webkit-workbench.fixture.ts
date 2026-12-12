import { brand } from "@harness/brand";
import { UiWorkspaceService, type WorkspaceId } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";

export async function createWorkspace(root: string, name: string): Promise<string> {
  const workspaces = appScope().get(UiWorkspaceService);
  while (!workspaces.synced.value) await new Promise((resolve) => setTimeout(resolve, 20));
  return workspaces.createWorkspace({ name, folders: [root] }).id;
}

export function removeWorkspace(id: string): void {
  appScope().get(UiWorkspaceService).removeWorkspace(brand<WorkspaceId>(id));
}

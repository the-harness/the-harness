import { brand } from "@harness/brand";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export async function createWorkspace(root: string, name: string): Promise<string> {
  const workspaces = appScope().get(UiWorkspaceManagerService);
  while (!workspaces.synced.value) await new Promise((resolve) => setTimeout(resolve, 20));
  return workspaces.createWorkspace({ name, folders: [await resolveAppOsPath(root)] }).id;
}

export function removeWorkspace(id: string): void {
  appScope().get(UiWorkspaceManagerService).removeWorkspace(brand<WorkspaceId>(id));
}

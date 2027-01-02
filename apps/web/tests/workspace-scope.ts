import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";

export function activeWorkspaceScope() {
  const workspaces = appScope().get(UiWorkspaceManagerService);
  return workspaces.scope(workspaces.currentWorkspace.value?.id);
}

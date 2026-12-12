import { UiSessionsService } from "@harness/ui-sessions";
import { StateSyncClientService } from "@harness/state-sync";
import { UiWorkspaceService, WorkspaceStateSyncContract } from "@harness/ui-workspace";
import { effectScope, nextTick } from "vue";
import { appScope } from "./app-scope.ts";

export function addRoot(root: string) {
  appScope().get(UiWorkspaceService).addRoot(root);
}

export async function addRootWhenSynced(root: string): Promise<void> {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService);
  const sessions = scope.get(UiSessionsService);
  while (!workspace.synced.value || !sessions.synced.value) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  workspace.addRoot(root);
  await nextTick();
}

export function activeRoots() {
  return appScope().get(UiWorkspaceService).activeRoots.value;
}

export async function removeRoots(roots: readonly string[]) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService);
  for (const root of roots) workspace.removeRoot(root);
  const sync = effectScope();
  const { items } = sync.run(() => scope.get(StateSyncClientService).use(WorkspaceStateSyncContract))!;
  try {
    while (items.pendingCount) await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    sync.stop();
  }
}

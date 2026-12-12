import { watch } from "vue";
import type { UiSessionsService } from "@harness/ui-sessions";
import type { UiWorkbenchService } from "@harness/ui-workbench";
import type { UiWorkspaceService } from "@harness/ui-workspace";

export function syncWorkspaceFromPrimary(
  sessions: UiSessionsService,
  workspaces: UiWorkspaceService,
  workbench: UiWorkbenchService,
): void {
  watch(
    () => {
      const target = workbench.primaryTarget.value;
      if (target?.kind !== "session") return undefined;
      const session = sessions.sessions.value.find(({ id }) => id === target.id);
      return session && workspaces.getWorkspace(session.workspaceId)?.id;
    },
    (workspaceId) => {
      if (workspaceId && !workspaces.getWorkspace(workspaces.activeWorkspaceId.value)) {
        workspaces.activeWorkspaceId.value = workspaceId;
      }
    },
    { immediate: true },
  );
}

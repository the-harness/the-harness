import { watch } from "vue";
import type { UiSessionDigestService } from "@harness/session-digest/ui";
import type { UiSessionManagerService } from "@harness/session-manager/ui";
import type { UiTabsService } from "@harness/ui-tabs";
import type { UiWorkspaceService } from "@harness/ui-workspace";

export function syncWorkspaceFromPrimary(
  sessions: UiSessionManagerService,
  digests: UiSessionDigestService,
  workspaces: UiWorkspaceService,
  tabs: UiTabsService,
): void {
  watch(
    () => {
      const target = tabs.primaryTarget.value;
      if (target?.kind !== "session") return undefined;
      const session = sessions.sessions.value.find(({ id }) => id === target.id);
      return session && workspaces.getWorkspace(digests.workspaceId(session.id))?.id;
    },
    (workspaceId) => {
      if (workspaceId && !workspaces.getWorkspace(workspaces.activeWorkspaceId.value)) {
        workspaces.activeWorkspaceId.value = workspaceId;
      }
    },
    { immediate: true },
  );
}

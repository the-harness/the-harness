import type { UiSessionDigestService } from "@harness/session-digest/ui";
import type { UiSessionManagerService } from "@harness/session-manager/ui";
import type { UiTabsService } from "@harness/ui-tabs";
import type { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { watch } from "vue";
import { WelcomeTabDescriptor } from "./primaryView.ts";
import { ChatTabDescriptor } from "./tabs/ChatTab.ts";

export function syncWorkspaceFromPrimary(
  _sessions: UiSessionManagerService,
  digests: UiSessionDigestService,
  workspaces: UiWorkspaceManagerService,
  tabs: UiTabsService,
): void {
  watch(
    () => {
      const descriptor = tabs.get("primary")?.descriptor;
      if (!(descriptor instanceof ChatTabDescriptor)) return undefined;
      return workspaces.getWorkspace(digests.workspaceId(descriptor.sessionId))?.id;
    },
    (workspaceId) => {
      if (workspaceId && !workspaces.getWorkspace(workspaces.activeWorkspaceId.value)) {
        workspaces.activeWorkspaceId.value = workspaceId;
      }
    },
    { immediate: true },
  );

  watch(
    () => {
      if (!workspaces.synced.value) return false;
      const descriptor = tabs.get("primary")?.descriptor;
      if (!descriptor || !("workspaceId" in descriptor) || typeof descriptor.workspaceId !== "string") {
        return false;
      }
      return !workspaces.getWorkspace(descriptor.workspaceId as WorkspaceId);
    },
    (removed) => {
      if (removed) tabs.openPrimary("primary", WelcomeTabDescriptor.create());
    },
  );
}

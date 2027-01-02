import { brand } from "@harness/brand";
import type { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import type { UiSessionManagerService } from "@harness/session-manager/ui";
import type { UiSessionTitleService } from "@harness/session-title/ui";
import type { UiTabsService } from "@harness/ui-tabs";
import type { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { watch, watchEffect } from "vue";
import { WelcomeTabDescriptor } from "./primaryView.ts";
import { ChatTabDescriptor } from "./tabs/ChatTab.ts";

const knownSessionWorkspaces = new WeakMap<UiSessionManagerService, Map<SessionId, WorkspaceId>>();

function getKnownSessionWorkspaces(
  sessions: UiSessionManagerService,
): Map<SessionId, WorkspaceId> {
  let map = knownSessionWorkspaces.get(sessions);
  if (!map) {
    map = new Map();
    knownSessionWorkspaces.set(sessions, map);
  }
  return map;
}

export function isSessionDescendant(
  digests: UiSessionDigestService | undefined,
  candidateId: SessionId,
  ancestorId: SessionId,
): boolean {
  if (candidateId === ancestorId) return true;
  if (!digests) return false;
  let current: SessionId | undefined = candidateId;
  const visited = new Set<SessionId>();
  while (current !== undefined && !visited.has(current)) {
    visited.add(current);
    const parentId = digests.parentId(current);
    if (parentId === ancestorId) return true;
    current = parentId;
  }
  return false;
}

export function syncChatTabTitles(
  sessions: UiSessionManagerService,
  digests: UiSessionDigestService,
  titles: UiSessionTitleService,
  tabs: UiTabsService,
): void {
  const known = getKnownSessionWorkspaces(sessions);
  watchEffect(() => {
    const activeId = sessions.activeId.value;
    if (activeId) {
      known.set(activeId, digests.workspaceId(activeId));
    }
    for (const tab of tabs.tabs.values()) {
      const { descriptor } = tab;
      if (!(descriptor instanceof ChatTabDescriptor)) continue;
      known.set(descriptor.sessionId, digests.workspaceId(descriptor.sessionId));
      tab.title = titles.title(descriptor.sessionId) || descriptor.defaultTitle;
    }
  });
}

export function watchSidechatTabsOnPrimaryChange(
  digests: UiSessionDigestService | undefined,
  tabs: UiTabsService,
): void {
  watch(
    () => {
      const descriptor = tabs.get("primary")?.descriptor;
      return descriptor instanceof ChatTabDescriptor ? descriptor.sessionId : undefined;
    },
    (nextRootId) => {
      for (const tab of [...tabs.tabs.values()]) {
        if (!(tab.descriptor instanceof ChatTabDescriptor) || !tab.descriptor.sidechat) continue;
        if (!nextRootId || !isSessionDescendant(digests, tab.descriptor.sessionId, nextRootId)) {
          tabs.close(tab.tabId);
        }
      }
    },
  );
}

export function cleanupRemovedSessionViews(
  removedId: SessionId,
  sessions: UiSessionManagerService,
  digests: UiSessionDigestService | undefined,
  tabs: UiTabsService,
  workspaces: UiWorkspaceManagerService | undefined,
): void {
  const known = getKnownSessionWorkspaces(sessions);
  for (const tab of [...tabs.tabs.values()]) {
    if (
      tab.descriptor instanceof ChatTabDescriptor &&
      isSessionDescendant(digests, tab.descriptor.sessionId, removedId)
    ) {
      tabs.close(tab.tabId);
    }
  }
  const primaryDescriptor = tabs.get("primary")?.descriptor;
  const primarySessionId =
    primaryDescriptor instanceof ChatTabDescriptor ? primaryDescriptor.sessionId : undefined;
  if (primarySessionId && isSessionDescendant(digests, primarySessionId, removedId)) {
    const workspaceId = known.get(primarySessionId);
    if (!workspaceId || !workspaces?.getWorkspace(workspaceId) || !workspaces.open(workspaceId)) {
      tabs.openPrimary("primary", WelcomeTabDescriptor.create());
    }
  }
}

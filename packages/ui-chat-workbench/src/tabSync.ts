import { brand } from "@harness/brand";
import type { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId, SessionInfo } from "@harness/session-manager/types";
import type { UiSessionManagerService } from "@harness/session-manager/ui";
import type { UiSessionTitleService } from "@harness/session-title/ui";
import type { UiTabsService } from "@harness/ui-tabs";
import type { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { watch, watchEffect } from "vue";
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
  sessions: readonly SessionInfo[],
  candidateId: SessionId,
  ancestorId: SessionId,
): boolean {
  if (candidateId === ancestorId) return true;
  const byId = new Map(sessions.map((item) => [item.id, item]));
  let current = byId.get(candidateId);
  const visited = new Set<SessionId>();
  while (current?.parentId && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.parentId === ancestorId) return true;
    current = byId.get(current.parentId);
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
    const list = sessions.sessions.value;
    for (const item of list) {
      known.set(item.id, digests.workspaceId(item.id));
    }
    for (const tab of tabs.tabs.values()) {
      const { descriptor } = tab;
      if (!(descriptor instanceof ChatTabDescriptor)) continue;
      if (list.some((item) => item.id === descriptor.sessionId)) {
        tab.title = titles.title(descriptor.sessionId) || descriptor.defaultTitle;
      }
    }
  });
}

export function watchSidechatTabsOnPrimaryChange(
  sessions: UiSessionManagerService,
  tabs: UiTabsService,
): void {
  watch(
    () => tabs.primaryTarget.value,
    (nextTarget) => {
      const nextRootId = nextTarget?.kind === "session" && nextTarget.id ? brand<SessionId>(nextTarget.id) : undefined;
      const list = sessions.sessions.value;
      for (const tab of [...tabs.tabs.values()]) {
        if (!(tab.descriptor instanceof ChatTabDescriptor) || !tab.descriptor.sidechat) continue;
        if (!nextRootId || !isSessionDescendant(list, tab.descriptor.sessionId, nextRootId)) {
          tabs.close(tab.tabId);
        }
      }
    },
  );
}

export function cleanupRemovedSessionViews(
  removedId: SessionId,
  sessions: UiSessionManagerService,
  tabs: UiTabsService,
  workspaces: UiWorkspaceManagerService | undefined,
): void {
  const known = getKnownSessionWorkspaces(sessions);
  const list = sessions.sessions.value;
  for (const tab of [...tabs.tabs.values()]) {
    if (tab.descriptor instanceof ChatTabDescriptor && isSessionDescendant(list, tab.descriptor.sessionId, removedId)) {
      tabs.close(tab.tabId);
    }
  }
  const target = tabs.primaryTarget.value;
  if (target?.kind === "session" && target.id && isSessionDescendant(list, brand<SessionId>(target.id), removedId)) {
    const workspaceId = known.get(brand<SessionId>(target.id));
    if (workspaceId && workspaces?.getWorkspace(workspaceId)) {
      tabs.openPrimary("workspace", workspaceId);
    } else {
      tabs.primaryTarget.value = undefined;
    }
  }
}

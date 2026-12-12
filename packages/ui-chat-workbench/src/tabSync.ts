import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import type { UiSessionsService, SessionView } from "@harness/ui-sessions";
import type { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import type { UiWorkspaceService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { watch } from "vue";
import { ChatTabDescriptor } from "./tabs/ChatTab.ts";

const knownSessionWorkspaces = new WeakMap<UiSessionsService, Map<SessionId, WorkspaceId>>();

function getKnownSessionWorkspaces(sessions: UiSessionsService): Map<SessionId, WorkspaceId> {
  let map = knownSessionWorkspaces.get(sessions);
  if (!map) {
    map = new Map();
    knownSessionWorkspaces.set(sessions, map);
  }
  return map;
}

export function isSessionDescendant(
  sessions: readonly SessionView[],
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

export function syncChatTabTitles(sessions: UiSessionsService, tabs: UiTabsService): void {
  const known = getKnownSessionWorkspaces(sessions);
  watch(
    [sessions.sessions, () => [...tabs.tabs.values()]],
    ([list, chatTabs]) => {
      for (const item of list) {
        known.set(item.id, item.workspaceId);
      }
      for (const tab of chatTabs) {
        const { descriptor } = tab;
        if (!(descriptor instanceof ChatTabDescriptor)) continue;
        const session = list.find((item) => item.id === descriptor.sessionId);
        if (session) tab.title = session.title || descriptor.defaultTitle;
      }
    },
    { immediate: true },
  );
}

export function watchSidechatTabsOnPrimaryChange(
  sessions: UiSessionsService,
  tabs: UiTabsService,
  workbench: UiWorkbenchService,
): void {
  watch(
    () => workbench.primaryTarget.value,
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
  sessions: UiSessionsService,
  tabs: UiTabsService,
  workbench: UiWorkbenchService,
  workspaces: UiWorkspaceService | undefined,
): void {
  const known = getKnownSessionWorkspaces(sessions);
  const list = sessions.sessions.value;
  for (const tab of [...tabs.tabs.values()]) {
    if (tab.descriptor instanceof ChatTabDescriptor && isSessionDescendant(list, tab.descriptor.sessionId, removedId)) {
      tabs.close(tab.tabId);
    }
  }
  const target = workbench.primaryTarget.value;
  if (target?.kind === "session" && target.id && isSessionDescendant(list, brand<SessionId>(target.id), removedId)) {
    const workspaceId = known.get(brand<SessionId>(target.id));
    if (workspaceId && workspaces?.getWorkspace(workspaceId)) {
      workbench.openPrimary("workspace", workspaceId);
    } else {
      workbench.clearPrimary();
    }
  }
}

<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: TreeView, Button
  Adaptation: Conversation navigation with keyboard-accessible pinned shortcuts, independent tree sizing, and workspace empty state.
  The empty-state layout follows VS Code's ViewWelcomeController (1f8d8b21a2e98baccf533e6f453156b0a323ea84).
-->
<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch } from "vue";
import { brand } from "@harness/brand";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import {
  ChildrenSessionBucket,
  UngroupedSessionBucket,
  UiSessionListService,
  WorkspaceSessionBucket,
  type SessionListBucket,
  type SessionListBucketView,
  type SessionListItem,
} from "./index.ts";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionPinService } from "@harness/session-pin/ui";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiCommandsService } from "@harness/ui-commands";
import { Button, ContextMenu, IconButton } from "@harness/ui-components-base";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import {
  Tree,
  TreeLabel,
  type ContextMenuAnchor,
  type TreeAction,
  type TreeNode,
} from "@harness/ui-components-tree";
import { UiTabsService } from "@harness/ui-tabs";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";

const primarySidebar = useOptionalService(UiPrimarySidebarService);
const tabs = useService(UiTabsService);
const workspaceService = useService(UiWorkspaceManagerService);
const sessionsService = useService(UiSessionManagerService);
const sessionListService = useOptionalService(UiSessionListService);
const draftsService = useOptionalService(UiSessionDraftService);
const digests = useService(UiSessionDigestService);
const titles = useService(UiSessionTitleService);
const launcher = useService(UiSessionLauncherService);
const sessionStatus = useService(UiSessionStatusService);
const pinService = useOptionalService(UiSessionPinService);
const notifications = useOptionalService(UiNotificationService);
const commands = useOptionalService(UiCommandsService);

function openWorkspaceConfig(workspace: { id: WorkspaceId }) {
  workspaceService.activeWorkspaceId.value = workspace.id;
  workspaceService.open(workspace.id);
}

const workspaces = workspaceService.workspaces;
const sessionList = computed<readonly SessionListItem[]>(() => []);
const findSession = (id: string) => sessionListService?.item(brand<SessionId>(id));
const viewport = ref<HTMLElement>();
const treeViewport = ref<HTMLElement>();
const treeHeight = ref(0);
const tree = ref<InstanceType<typeof Tree>>();
const expandedIds = ref<string[]>([]);
const selectedId = ref("");
const focusedId = ref<string>();
const editingId = ref("");
const renameDraft = ref("");
const renameInvalid = computed(() => Boolean(editingId.value) && !renameDraft.value.trim());
const renameErrorId = useId();
const contextMenu = ref<InstanceType<typeof ContextMenu>>();
const menuTarget = shallowRef<{ nodeId?: string; workspaceId?: WorkspaceId }>({});
const contextMenuOpen = ref(false);

const sessionActions: readonly TreeAction[] = [
  { id: "rename", label: "Rename conversation", icon: "i-codicon-edit" },
  { id: "open-tab", label: "Open in new tab", icon: "i-codicon-open-preview" },
  { id: "delete", label: "Delete conversation…", icon: "i-codicon-trash" },
];
const workspaceActions: readonly TreeAction[] = [
  { id: "rename-workspace", label: "Rename workspace", icon: "i-codicon-edit" },
  { id: "duplicate-workspace", label: "Duplicate workspace", icon: "i-codicon-copy" },
  { id: "delete-workspace", label: "Delete workspace…", icon: "i-codicon-trash" },
];

const childSessions = computed(() => new Map<string, SessionListItem[]>());

function toSessionNode(session: (typeof sessionList.value)[number]): TreeNode {
  const status = sessionStatus.present(session.id);
  const pinAction: TreeAction = isPinned(session.id)
    ? { id: "unpin", label: "Unpin conversation", icon: "i-codicon-pinned" }
    : { id: "pin", label: "Pin conversation", icon: "i-codicon-pin" };
  const children = childSessions.value.get(session.id)
    ?.toSorted((a, b) => digests.updatedAt(b.id) - digests.updatedAt(a.id))
    .map(toSessionNode);
  return {
    id: session.id,
    label: titles.title(session.id),
    description: status.description ?? digests.label(session.id),
    icon: status.icon,
    decoration: status.tooltip ? { tooltip: status.tooltip } : undefined,
    actions: session.parentId === undefined ? [pinAction, ...sessionActions] : sessionActions,
    children: children?.length ? children : undefined,
  };
}

function sessionStatusDot(id: string) {
  if (
    id === newWorkspaceNodeId ||
    id.startsWith("workspace:") ||
    id.startsWith(newSessionPrefix) ||
    id.startsWith(loadMorePrefix) ||
    id.startsWith(showLessPrefix)
  ) {
    return undefined;
  }
  if (sessionListService) {
    const status = sessionListService.item(id as SessionId)?.status;
    if (!status?.color) return undefined;
    return { color: status.color, pulse: Boolean(status.pulse), tooltip: status.tooltip };
  }
  const status = sessionStatus.present(id as SessionId);
  if (!status.color) return undefined;
  return { color: status.color, pulse: Boolean(status.pulse), tooltip: status.tooltip };
}

function flattenNodes(nodes: readonly TreeNode[]): TreeNode[] {
  return nodes.flatMap((node) => [node, ...flattenNodes(node.children ?? [])]);
}

function expandAncestors(session: (typeof sessionList.value)[number]) {
  const ids: string[] = [];
  for (let parent = session.parentId; parent !== undefined; parent = findSession(parent)?.parentId) {
    ids.push(parent);
  }
  const missing = ids.filter((id) => !expandedIds.value.includes(id));
  if (missing.length) expandedIds.value = [...expandedIds.value, ...missing];
}

function isPinned(id: SessionId): boolean {
  return pinService?.isPinned(id) ?? false;
}

function pinnedAt(id: SessionId): number | undefined {
  return pinService?.pinnedAt(id);
}

const pinnedSessions = computed(() => {
  if (sessionListService) {
    return sessionListService.pinnedItems.value.map((item) => ({
      id: item.id,
      title: item.title,
      parentId: item.parentId,
      workspaceId: item.workspaceId,
      item,
    }));
  }
  return sessionList.value
    .filter((session) => isPinned(session.id))
    .toSorted((a, b) => (pinnedAt(b.id) ?? 0) - (pinnedAt(a.id) ?? 0))
    .map((session) => ({
      id: session.id,
      title: titles.title(session.id),
      parentId: session.parentId,
      workspaceId: digests.workspaceId(session.id),
      item: undefined as SessionListItem | undefined,
    }));
});

function sortGroupSessions(
  sessions: readonly (typeof sessionList.value)[number][],
): (typeof sessionList.value)[number][] {
  return sessions.toSorted((a, b) => {
    const aPinnedAt = pinnedAt(a.id);
    const bPinnedAt = pinnedAt(b.id);
    const aPinned = aPinnedAt !== undefined;
    const bPinned = bPinnedAt !== undefined;
    if (aPinned && bPinned) return (bPinnedAt ?? 0) - (aPinnedAt ?? 0);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    return digests.updatedAt(b.id) - digests.updatedAt(a.id);
  });
}

const newWorkspaceNodeId = "action:new-workspace";
const newSessionPrefix = "new-session:";
const loadMorePrefix = "load-more:";
const showLessPrefix = "show-less:";
const creatingWorkspace = ref(false);
const openFolder = computed(() => {
  if (commands?.has("create-workspace")) return () => commands.execute("create-workspace");
  const action = primarySidebar?.panels().find((panel) => panel.id === "sessions")?.titleActions
    ?.find((action) => action.id === "open-folder-as-workspace");
  return action && "run" in action ? action.run : undefined;
});

const paginationBuckets = new Map<string, SessionListBucket>();

function canShowLessOnLoadMoreRow(nodeId: string): SessionListBucket | undefined {
  if (!nodeId.startsWith(loadMorePrefix) || !sessionListService) return undefined;
  const bucket = paginationBuckets.get(nodeId);
  if (!bucket) return undefined;
  return sessionListService.bucket(bucket).canShowLess ? bucket : undefined;
}

function trailingPaginationNodes(
  bucket: SessionListBucket,
  state: SessionListBucketView,
): TreeNode[] {
  const nodes: TreeNode[] = [];
  const key = bucket.key();
  if (state.hasMore) {
    const id = `${loadMorePrefix}${key}`;
    paginationBuckets.set(id, bucket);
    const label = state.loading
      ? "Loading…"
      : state.remainingCount > 0
        ? `Show ${state.remainingCount} More`
        : "Show More";
    nodes.push({
      id,
      label,
      icon: state.loading ? "i-codicon-loading" : "i-codicon-chevron-down",
      disabled: state.loading,
    });
  } else if (state.canShowLess) {
    const id = `${showLessPrefix}${key}`;
    paginationBuckets.set(id, bucket);
    nodes.push({
      id,
      label: "Show less",
      icon: "i-codicon-chevron-up",
    });
  }
  return nodes;
}

function toListItemNode(item: SessionListItem): TreeNode {
  const pinned = item.pinnedAt !== undefined;
  const pinAction: TreeAction = pinned
    ? { id: "unpin", label: "Unpin conversation", icon: "i-codicon-pinned" }
    : { id: "pin", label: "Pin conversation", icon: "i-codicon-pin" };

  let children: TreeNode[] | undefined;
  let childLoading = false;
  if (item.hasChildren && sessionListService) {
    const childBucket = ChildrenSessionBucket.create({ parentId: item.id });
    const childView = sessionListService.bucket(childBucket);
    childLoading = childView.loading;
    if (childView.items.length > 0 || childView.hasMore || childView.canShowLess) {
      children = [
        ...childView.items.map(toListItemNode),
        ...trailingPaginationNodes(childBucket, childView),
      ];
    }
  }

  const status = item.status ?? sessionStatus.present(undefined);

  return {
    id: item.id,
    label: item.title,
    description: status.description,
    icon: status.icon,
    decoration: status.tooltip ? { tooltip: status.tooltip } : undefined,
    actions: item.parentId === undefined ? [pinAction, ...sessionActions] : sessionActions,
    hasChildren: item.hasChildren,
    loading: childLoading,
    children,
  };
}

const treeNodes = computed<TreeNode[]>(() => {
  const workspaceIds = new Set(workspaces.value.map(({ id }) => id));
  if (sessionListService) {
    paginationBuckets.clear();
    const workspaceNodes = workspaces.value.map((workspace) => {
      const remote = workspaceService.getRemoteInfo(workspace.id);
      const wsBucket = WorkspaceSessionBucket.create({ workspaceId: workspace.id });
      const wsView = sessionListService.bucket(wsBucket);
      const sessions = wsView.items.map(toListItemNode);
      return {
        id: `workspace:${workspace.id}`,
        label: workspace.name,
        description: remote?.name,
        icon: remote ? "i-codicon-vm-connect" : "i-codicon-folder-library",
        loading: wsView.loading && wsView.items.length === 0,
        children: [
          {
            id: `${newSessionPrefix}${workspace.id}`,
            label: "New session",
            icon: "i-codicon-new-session",
          },
          ...sessions,
          ...trailingPaginationNodes(wsBucket, wsView),
        ],
        actions: workspaceActions,
      };
    });
    const ungroupedBucket = UngroupedSessionBucket.create();
    const ungroupedView = sessionListService.bucket(ungroupedBucket);
    const ungrouped = [
      ...ungroupedView.items.map(toListItemNode),
      ...trailingPaginationNodes(ungroupedBucket, ungroupedView),
    ];
    const newWorkspaceNodes: TreeNode[] =
      openFolder.value && (ungrouped.length > 0 || workspaceNodes.length > 0)
        ? [{ id: newWorkspaceNodeId, label: "New workspace", icon: "i-codicon-add" }]
        : [];
    return [...ungrouped, ...workspaceNodes, ...newWorkspaceNodes];
  }

  const workspaceNodes = workspaces.value.map((workspace) => {
    const remote = workspaceService.getRemoteInfo(workspace.id);
    const sessions = sortGroupSessions(
      sessionList.value.filter((session) => digests.workspaceId(session.id) === workspace.id),
    ).map(toSessionNode);
    return {
      id: `workspace:${workspace.id}`,
      label: workspace.name,
      description: remote?.name,
      icon: remote ? "i-codicon-vm-connect" : "i-codicon-folder",
      children: [
        {
          id: `${newSessionPrefix}${workspace.id}`,
          label: "New session",
          icon: "i-codicon-new-session",
        },
        ...sessions,
      ],
      actions: workspaceActions,
    };
  });
  const ungrouped = sortGroupSessions(
    sessionList.value.filter((session) => !workspaceIds.has(digests.workspaceId(session.id))),
  ).map(toSessionNode);
  const newWorkspaceNodes: TreeNode[] =
    openFolder.value && (ungrouped.length > 0 || workspaceNodes.length > 0)
      ? [{ id: newWorkspaceNodeId, label: "New workspace", icon: "i-codicon-add" }]
      : [];
  return [...ungrouped, ...workspaceNodes, ...newWorkspaceNodes];
});

async function triggerCreateWorkspace() {
  if (!openFolder.value || creatingWorkspace.value) return;
  creatingWorkspace.value = true;
  try {
    await openFolder.value();
  } finally {
    creatingWorkspace.value = false;
    if (selectedId.value) tree.value?.focus(selectedId.value);
  }
}

function expandWorkspace(id: WorkspaceId) {
  const nodeId = `workspace:${id}`;
  if (workspaceService.getWorkspace(id) && !expandedIds.value.includes(nodeId)) {
    expandedIds.value = [...expandedIds.value, nodeId];
  }
}

if (sessionListService) {
  void sessionListService.ensure(UngroupedSessionBucket.create());
  watch(
    () => [...expandedIds.value],
    (next, prev) => {
      const nextSet = new Set(next);
      for (const id of next) {
        if (id.startsWith("workspace:")) {
          const workspaceId = brand<WorkspaceId>(id.slice("workspace:".length));
          void sessionListService.ensure(WorkspaceSessionBucket.create({ workspaceId }));
        } else {
          const cached = sessionListService.item(brand<SessionId>(id));
          if (cached?.hasChildren) {
            void sessionListService.ensure(
              ChildrenSessionBucket.create({ parentId: cached.id }),
            );
          }
        }
      }
      for (const id of prev ?? []) {
        if (nextSet.has(id)) continue;
        if (id.startsWith("workspace:")) {
          const workspaceId = brand<WorkspaceId>(id.slice("workspace:".length));
          sessionListService.showLess(WorkspaceSessionBucket.create({ workspaceId }));
        } else {
          sessionListService.showLess(
            ChildrenSessionBucket.create({ parentId: brand<SessionId>(id) }),
          );
        }
      }
    },
    { immediate: true },
  );
}

watch(
  () => workspaces.value.map(({ id }) => id),
  (ids, previous) => {
    for (const id of ids) {
      if (!previous?.includes(id)) expandWorkspace(id);
    }
  },
  { immediate: true },
);
const primaryViewTarget = computed<
  | { readonly kind: "session"; readonly id: SessionId }
  | { readonly kind: "workspace"; readonly id: WorkspaceId }
  | undefined
>(() => {
  const descriptor = tabs.get("primary")?.descriptor;
  if (!descriptor) return undefined;
  if ("sessionId" in descriptor && typeof descriptor.sessionId === "string") {
    return { kind: "session", id: brand<SessionId>(descriptor.sessionId) };
  }
  if ("workspaceId" in descriptor && typeof descriptor.workspaceId === "string") {
    return { kind: "workspace", id: brand<WorkspaceId>(descriptor.workspaceId) };
  }
  return undefined;
});
const activeDraftWorkspaceId = computed<WorkspaceId | undefined>(() => {
  const target = primaryViewTarget.value;
  if (target?.kind !== "session") return undefined;
  return draftsService?.isDraft(target.id) ? digests.workspaceId(target.id) : undefined;
});
const primarySession = computed(() => {
  const target = primaryViewTarget.value;
  if (target?.kind !== "session") return undefined;
  if (draftsService?.isDraft(target.id)) return undefined;
  return findSession(target.id) ?? { id: target.id, parentId: digests.parentId(target.id) };
});
const currentConversationSelected = computed(() => {
  const target = primaryViewTarget.value;
  if (target?.kind !== "session") return false;
  const draft = activeDraftWorkspaceId.value;
  return selectedId.value === target.id ||
    (draft !== undefined && selectedId.value === `${newSessionPrefix}${draft}`);
});

function revealConversation(id: string) {
  void nextTick(() => {
    if (selectedId.value !== id) return;
    tree.value?.setFocusedId(id);
    tree.value?.reveal(id);
  });
}

watch(
  [primaryViewTarget, () => primarySession.value?.id, () => activeDraftWorkspaceId.value],
  ([target]) => {
    if (target?.kind === "workspace") {
      selectedId.value = `workspace:${target.id}`;
      return;
    }
    if (target?.kind === "session") {
      if (sessionListService) {
        const targetId = target.id;
        selectedId.value = targetId;
        void sessionListService.resolve(targetId).then((item) => {
          if (primaryViewTarget.value?.kind !== "session" || primaryViewTarget.value.id !== targetId) {
            return;
          }
          if (item?.workspaceId) expandWorkspace(item.workspaceId);
          void sessionListService.ensure(UngroupedSessionBucket.create());
          // Expand ancestors if this is a nested child session.
          if (item?.parentId) {
            const ids: string[] = [];
            let cur = item.parentId;
            while (cur !== undefined) {
              ids.push(cur);
              cur = sessionListService.item(cur)?.parentId;
            }
            const missing = ids.filter((id) => !expandedIds.value.includes(id));
            if (missing.length) expandedIds.value = [...expandedIds.value, ...missing];
          }
          revealConversation(targetId);
        });
        return;
      }
      const session = primarySession.value;
      if (session) {
        selectedId.value = target.id;
        expandWorkspace(digests.workspaceId(session.id));
        expandAncestors(session);
        revealConversation(session.id);
        return;
      }
      const draftWorkspaceId = activeDraftWorkspaceId.value;
      if (draftWorkspaceId) {
        selectedId.value = `${newSessionPrefix}${draftWorkspaceId}`;
        expandWorkspace(draftWorkspaceId);
        revealConversation(selectedId.value);
        return;
      }
      selectedId.value = target.id;
      return;
    }
    selectedId.value = "";
  },
  { immediate: true },
);
watch(viewport, (element, _, onCleanup) => {
  const dock = element?.closest<HTMLElement>(".dock-container");
  if (!dock) return;
  const onFocusIn = ({ target }: FocusEvent) => {
    if (focusedId.value === selectedId.value || !currentConversationSelected.value) return;
    if (target instanceof Element && target.closest(".chat-panel")) {
      tree.value?.setFocusedId(selectedId.value);
    }
  };
  dock.addEventListener("focusin", onFocusIn);
  onCleanup(() => dock.removeEventListener("focusin", onFocusIn));
});
watch(treeViewport, (element, _, onCleanup) => {
  if (!element) return;
  const measure = () => {
    treeHeight.value = Math.floor(element.getBoundingClientRect().height);
  };
  const observer = new ResizeObserver(measure);
  measure();
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});

function activateTreeSelection(id: string) {
  if (id === newWorkspaceNodeId) {
    void triggerCreateWorkspace();
    return;
  }
  if (id.startsWith(loadMorePrefix) && sessionListService) {
    const loadMoreBucket = paginationBuckets.get(id);
    if (loadMoreBucket) void sessionListService.loadMore(loadMoreBucket);
    return;
  }
  if (id.startsWith(showLessPrefix) && sessionListService) {
    const showLessBucket = paginationBuckets.get(id);
    if (showLessBucket) sessionListService.showLess(showLessBucket);
    return;
  }
  selectedId.value = id;
  if (id.startsWith(newSessionPrefix)) {
    createConversation(brand<WorkspaceId>(id.slice(newSessionPrefix.length)));
    return;
  }
  if (id.startsWith("workspace:")) {
    const workspace = workspaceService.getWorkspace(brand<WorkspaceId>(id.slice("workspace:".length)));
    if (workspace) openWorkspaceConfig(workspace);
    return;
  }
  if (sessionListService) {
    const sessionId = brand<SessionId>(id);
    const cached = sessionListService.item(sessionId);
    const wsId = cached?.workspaceId ?? digests.workspaceId(sessionId);
    workspaceService.activeWorkspaceId.value = wsId;
    sessionsService.open(sessionId);
    launcher.focusComposer(sessionId);
    return;
  }
  const session = findSession(id);
  if (!session) return;
  workspaceService.activeWorkspaceId.value = digests.workspaceId(session.id);
  sessionsService.open(session.id);
  launcher.focusComposer(session.id);
}

function selectTreeRow([id]: string[]) {
  if (
    id !== newWorkspaceNodeId &&
    !id?.startsWith(loadMorePrefix) &&
    !id?.startsWith(showLessPrefix)
  ) {
    selectedId.value = id ?? "";
  }
}

function onPinnedKeydown(id: string, event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "F2") {
    event.preventDefault();
    void startRename(id);
    return;
  }
  const session = findSession(id);
  if (session && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
    void openContextMenu(toSessionNode(session), event, event.target as HTMLElement);
  }
}

function unpinShortcut(id: SessionId) {
  tree.value?.closeFind();
  pinService?.unpin(id);
  if (sessionListService) {
    const cached = sessionListService.item(id);
    if (cached?.workspaceId) expandWorkspace(cached.workspaceId);
  } else {
    const session = findSession(id);
    if (session) {
      expandWorkspace(digests.workspaceId(session.id));
      expandAncestors(session);
    }
  }
  void nextTick(() => tree.value?.focus(id));
}

function createConversation(workspaceId: WorkspaceId) {
  workspaceService.activeWorkspaceId.value = workspaceId;
  expandWorkspace(workspaceId);
  launcher.openDraft(workspaceId);
}

function preserveComposerFocus(event: MouseEvent) {
  if (event.button !== 0 || !document.activeElement?.closest(".chat-panel .composer")) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const row = target.closest<HTMLElement>(".vc-tree-row");
  if (!row?.dataset.id || row.dataset.id.startsWith("workspace:")) return;
  const control = target.closest(
    "button, input, textarea, select, a[href], [contenteditable], [tabindex]",
  );
  if (control && row.contains(control)) return;
  event.preventDefault();
  event.stopPropagation();
}

async function startRename(id: string) {
  const cachedItem = sessionListService?.item(brand<SessionId>(id));
  const session = cachedItem ? undefined : findSession(id);
  const workspace = id.startsWith("workspace:") ? workspaceService.getWorkspace(brand<WorkspaceId>(id.slice("workspace:".length))) : undefined;
  if (!cachedItem && !session && !workspace) return;
  tree.value?.closeFind();
  if (cachedItem?.workspaceId) {
    expandWorkspace(cachedItem.workspaceId);
  } else if (session) {
    expandWorkspace(digests.workspaceId(session.id));
    expandAncestors(session);
  }
  await nextTick();
  tree.value?.reveal(id);
  editingId.value = id;
  renameDraft.value = workspace?.name ?? cachedItem?.title ?? titles.title(session!.id);
  await nextTick();
  const input = viewport.value?.querySelector<HTMLInputElement>(".session-rename");
  input?.focus();
  input?.select();
}

function finishRename(commit: boolean, restoreFocus = true) {
  const id = editingId.value;
  const title = renameDraft.value.trim();
  if (!id || (commit && !title && restoreFocus)) return;
  editingId.value = "";
  if (commit && title) {
    if (id.startsWith("workspace:")) workspaceService.updateWorkspace(brand<WorkspaceId>(id.slice("workspace:".length)), { name: title });
    else void titles.rename(brand<SessionId>(id), title);
  }
  if (!restoreFocus) return;
  void nextTick(() => {
    const hasRow = flattenNodes(treeNodes.value).some((node) => node.id === id);
    tree.value?.focus(hasRow ? id : undefined);
  });
}

function renameFocused(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const id = focusedId.value ?? selectedId.value;
  if (!id) return;
  event.preventDefault();
  void startRename(id);
}

function onRenameKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter" || event.key === "Escape") {
    event.preventDefault();
    finishRename(event.key === "Enter");
  }
}

async function confirmDelete(message: string, detail?: string): Promise<boolean> {
  if (!notifications) return window.confirm(message);
  const choice = await notifications.showMessage({
    modal: true,
    severity: "warning",
    message,
    detail,
    actions: ["Delete", "Cancel"],
    cancelAction: 1,
  });
  return choice === 0;
}

async function deleteWorkspace(id: WorkspaceId, name: string) {
  const detail = sessionListService
    ? "This will permanently delete the workspace and all its conversations."
    : "This will permanently delete the workspace and its conversations.";
  if (!(await confirmDelete(`Delete “${name}”?`, detail))) return;
  workspaceService.removeWorkspace(id);
  if (selectedId.value === `workspace:${id}`) {
    selectedId.value = "";
  }
}

async function onAction(action: TreeAction, node: TreeNode) {
  switch (action.id) {
    case "duplicate-workspace": {
      const copy = workspaceService.duplicateWorkspace(brand<WorkspaceId>(node.id.slice("workspace:".length)));
      if (copy) {
        selectedId.value = `workspace:${copy.id}`;
        openWorkspaceConfig(copy);
      }
      break;
    }
    case "delete-workspace":
      await deleteWorkspace(brand<WorkspaceId>(node.id.slice("workspace:".length)), node.label);
      break;
    case "rename-workspace":
      void startRename(node.id);
      break;
    case "pin":
      pinService?.pin(brand<SessionId>(node.id));
      break;
    case "unpin":
      pinService?.unpin(brand<SessionId>(node.id));
      break;
    case "rename":
      void startRename(node.id);
      break;
    case "open-tab": {
      if (sessionListService) {
        sessionsService.openTab(brand<SessionId>(node.id));
        break;
      }
      const session = findSession(node.id);
      if (session) sessionsService.openTab(session.id);
      break;
    }
    case "delete": {
      const hasChildren = Boolean(node.children?.length);
      const detail = hasChildren
        ? "This conversation and its child conversations will be permanently deleted."
        : "This conversation will be permanently deleted.";
      if (await confirmDelete(`Delete “${node.label}”?`, detail)) {
        sessionsService.remove(brand<SessionId>(node.id));
      }
      break;
    }
  }
}

const menuNode = computed(() => flattenNodes(treeNodes.value).find((node) => node.id === menuTarget.value.nodeId));
const menuGroups = computed(() => {
  const node = menuNode.value;
  if (menuTarget.value.nodeId && !node) return [];
  const workspaceId = node?.id.startsWith("workspace:") ? brand<WorkspaceId>(node.id.slice("workspace:".length)) : menuTarget.value.workspaceId;
  return sessionsService.menu.resolve({
    node, workspaceId, canCollapse: !!expandedIds.value.length,
    createConversation: () => {
      if (workspaceId) createConversation(workspaceId);
      else launcher.openDraft();
    },
    open: () => { if (node) activateTreeSelection(node.id); },
    runAction: (action) => { if (node) void onAction(action, node); },
    openFolder: openFolder.value,
    collapseAll: () => tree.value?.collapseAll(),
  });
});

async function openContextMenu(
  node: TreeNode | undefined,
  event: MouseEvent | KeyboardEvent,
  anchor?: ContextMenuAnchor,
) {
  const targetNode =
    node?.id === newWorkspaceNodeId ||
    node?.id.startsWith(newSessionPrefix) ||
    node?.id.startsWith(loadMorePrefix) ||
    node?.id.startsWith(showLessPrefix)
      ? undefined
      : node;
  menuTarget.value = { nodeId: targetNode?.id, workspaceId: workspaceService.currentWorkspace.value?.id };
  if (!menuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  const focusTarget = event.target instanceof HTMLElement && event.target.closest(".pinned-row")
    ? event.target.closest<HTMLElement>("button") ?? undefined
    : viewport.value?.querySelector<HTMLElement>('[role="tree"]');
  const menuAnchor = event instanceof MouseEvent ? event : anchor instanceof HTMLElement ? anchor : focusTarget;
  if (!menuAnchor) return;
  await nextTick();
  contextMenu.value?.show(menuAnchor, focusTarget ?? undefined);
}

function onBackgroundKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
  if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable]")) return;
  void openContextMenu(undefined, event);
}
</script>

<template>
  <section
    class="sessions-panel panel-fill"
    :class="{ 'current-conversation-selected': currentConversationSelected }"
    @mousedown.capture="preserveComposerFocus"
  >
    <div ref="viewport" class="navigator-viewport" @keydown="onBackgroundKeydown" @contextmenu="openContextMenu(undefined, $event)">
      <div v-if="pinnedSessions.length" class="sessions-section">
        <div class="sessions-section-header">Pinned</div>
        <div class="pinned-list" role="list" aria-label="Pinned conversations">
          <div
            v-for="session in pinnedSessions"
            :key="session.id"
            class="pinned-row"
            :class="{ selected: selectedId === session.id }"
            role="listitem"
            @keydown="onPinnedKeydown(session.id, $event)"
            @contextmenu.stop="
              openContextMenu(
                session.item ? toListItemNode(session.item) : toSessionNode(findSession(session.id)!),
                $event,
              )
            "
          >
            <button
              class="pinned-title"
              :title="session.title"
              :aria-current="selectedId === session.id ? 'true' : undefined"
              @click="activateTreeSelection(session.id)"
            >{{ session.title }}</button>
            <IconButton
              class="session-unpin"
              icon="i-codicon-pinned"
              label="Unpin conversation"
              title="Unpin conversation"
              @click.stop="unpinShortcut(session.id)"
            />
            <span
              v-if="sessionStatusDot(session.id)"
              class="session-status-dot"
              :class="{ pulse: sessionStatusDot(session.id)!.pulse }"
              :style="{ backgroundColor: sessionStatusDot(session.id)!.color }"
              :title="sessionStatusDot(session.id)!.tooltip"
              aria-hidden="true"
            />
          </div>
        </div>
      </div>
      <div v-if="pinnedSessions.length && treeNodes.length" class="sessions-section-header">Sessions</div>
      <div v-if="treeNodes.length" ref="treeViewport" class="sessions-tree-viewport">
        <Tree
          ref="tree"
          v-model:expanded-ids="expandedIds"
          :selected-ids="selectedId ? [selectedId] : []"
          :nodes="treeNodes"
          :multiple="false"
          :height="treeHeight"
          aria-label="Sessions"
          @update:selected-ids="selectTreeRow"
          @open="activateTreeSelection($event.id)"
          @contextmenu="openContextMenu"
          @focus-change="focusedId = $event"
          @keydown.f2="renameFocused"
        >
          <template #label="{ node, matches }">
            <input
              v-if="editingId === node.id"
              v-model="renameDraft"
              class="session-rename"
              :class="{ invalid: renameInvalid }"
              :aria-label="editingId.startsWith('workspace:') ? 'Workspace name' : 'Conversation title'"
              :aria-invalid="renameInvalid ? 'true' : undefined"
              :aria-describedby="renameInvalid ? renameErrorId : undefined"
              spellcheck="false"
              autocomplete="off"
              @mousedown.stop
              @click.stop
              @contextmenu.stop
              @keydown.stop="onRenameKeydown"
              @blur="finishRename(true, false)"
            />
            <TreeLabel v-else :label="node.label" :matches="matches" :title="node.label" />
          </template>
          <template #actions="{ node }">
            <IconButton
              v-if="node.actions?.some(action => action.id === 'unpin')"
              class="session-unpin"
              :tabindex="focusedId === node.id ? 0 : -1"
              icon="i-codicon-pinned"
              label="Unpin conversation"
              title="Unpin conversation"
              @click.stop="unpinShortcut(brand<SessionId>(node.id))"
            />
          </template>
          <template #trailing="{ node }">
            <IconButton
              v-if="canShowLessOnLoadMoreRow(node.id)"
              class="session-show-less"
              icon="i-codicon-chevron-up"
              label="Show less"
              title="Show less"
              @mousedown.stop
              @click.stop="sessionListService?.showLess(canShowLessOnLoadMoreRow(node.id)!)"
            />
            <span
              v-if="sessionStatusDot(node.id)"
              class="session-status-dot"
              :class="{ pulse: sessionStatusDot(node.id)!.pulse }"
              :style="{ backgroundColor: sessionStatusDot(node.id)!.color }"
              :title="sessionStatusDot(node.id)!.tooltip"
              aria-hidden="true"
            />
          </template>
        </Tree>
      </div>
      <div v-else-if="!workspaceService.synced.value || !(sessionListService?.synced.value ?? true)" class="panel-skeleton" aria-hidden="true">
        <div v-for="w in [62, 78, 54, 70, 48]" :key="w" class="panel-skeleton-row">
          <span class="panel-skeleton-bar" :style="{ width: `${w}%` }" />
        </div>
      </div>
      <div v-else class="workspace-empty">
        <p role="status">No workspaces yet.</p>
        <Button v-if="openFolder" variant="primary" class="add-workspace" @click="openFolder">
          Add Workspace
        </Button>
      </div>
    </div>
    <p v-if="renameInvalid" :id="renameErrorId" class="navigator-error" role="alert">
      Enter a name.
    </p>
    <ContextMenu ref="contextMenu" v-model:open="contextMenuOpen" :groups="menuGroups"
      :label="menuNode ? `Actions for ${menuNode.label}` : 'Sessions actions'" />
  </section>
</template>

<style scoped>
.sessions-panel {
  background: var(--surface);
}

.sessions-panel :deep(.vc-tree-node-icon) {
  width: 15px;
  height: 15px;
}

.dock-container:has(.dv-groupview:focus-within .chat-panel)
  .sessions-panel.current-conversation-selected
  :deep(.vc-tree-row.selected) {
  --vc-row-background: var(--active-selection);
  --vc-row-icon: var(--vscode-list-activeSelectionIconForeground);
  color: var(--active-selection-fg);
  outline: var(--vc-row-selected-focus-outline);
}

.sessions-section {
  border-bottom: 1px solid var(--panel-border);
  max-height: 35%;
  flex-shrink: 0;
  overflow: auto;
}

.sessions-section-header {
  display: flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--foreground);
  user-select: none;
}

.pinned-list {
  display: flex;
  flex-direction: column;
}

.pinned-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  height: 22px;
  padding: 0 6px 0 12px;
  font-size: 13px;
  cursor: pointer;
  user-select: none;
}

.pinned-row:hover {
  background: var(--list-hover-background);
}

.pinned-row.selected {
  background: var(--inactive-selection);
}

.pinned-title {
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.session-unpin {
  flex-shrink: 0;
  opacity: 0.8;
}

.session-unpin:hover {
  opacity: 1;
}

.session-status-dot {
  display: inline-block;
  width: 5px;
  height: 5px;
  margin: 0 3px;
  border-radius: 50%;
  flex-shrink: 0;
}

.session-status-dot.pulse {
  animation: session-status-pulse 1.6s ease-in-out infinite;
}

@keyframes session-status-pulse {
  0%, 100% {
    opacity: 1;
  }
  50% {
    opacity: 0.3;
  }
}

@media (prefers-reduced-motion: reduce) {
  .session-status-dot.pulse {
    animation: none;
  }
}

.navigator-viewport {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.sessions-tree-viewport {
  flex: 1;
  min-height: 0;
}

.pinned-title:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.workspace-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1em;
  padding: 1em 20px;
}

.workspace-empty p {
  width: 100%;
}

.add-workspace {
  width: 100%;
  max-width: 300px;
}

.add-workspace:focus-visible {
  background: var(--button-hover);
  outline-offset: 2px;
}

.navigator-viewport :deep(.vc-tree-row[data-id="action:new-workspace"] .vc-tree-label),
.navigator-viewport :deep(.vc-tree-row[data-id^="new-session:"]:not(.selected) .vc-tree-label),
.navigator-viewport :deep(.vc-tree-row[data-id^="load-more:"]:not(.selected) .vc-tree-label),
.navigator-viewport :deep(.vc-tree-row[data-id^="show-less:"]:not(.selected) .vc-tree-label) {
  color: var(--muted);
}

.navigator-viewport :deep(.vc-tree-row[data-id="action:new-workspace"]:hover .vc-tree-label),
.navigator-viewport :deep(.vc-tree-row[data-id^="new-session:"]:hover .vc-tree-label),
.navigator-viewport :deep(.vc-tree-row[data-id^="load-more:"]:hover .vc-tree-label),
.navigator-viewport :deep(.vc-tree-row[data-id^="show-less:"]:hover .vc-tree-label) {
  color: var(--strong);
}

.navigator-viewport :deep(.vc-tree-row .vc-tree-description) {
  display: block;
  max-width: 38%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-rename {
  flex: 1;
}

.navigator-error {
  padding: 4px 8px;
  color: var(--error-fg);
  background: var(--error-bg);
  font-size: 12px;
}

.panel-skeleton {
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.panel-skeleton-row {
  height: 14px;
  display: flex;
  align-items: center;
}

.panel-skeleton-bar {
  height: 10px;
  border-radius: 3px;
  background: var(--hover);
}
</style>

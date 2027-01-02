<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: SettingsEditor, SettingsRow, InputBox, SelectBox, ActionBar, Button
  Adaptation: Workspace configuration editor adapting VS Code SettingsEditor row geometry, focus navigation, and setting-list-widget inline add/edit/remove behavior for multi-folder workspaces; further settings are contributed through WorkspaceSettingsSlot.
-->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, effectScope, nextTick, onScopeDispose, reactive, ref, shallowRef, useId, watch } from "vue";
import { brand } from "@harness/brand";
import {
  ExecutorHostRpcContract,
  ExecutorHostStateSyncContract,
  sanitizeExecutorToolPrefix,
  type ExecutorHostEntry,
  type RemoteExecutorId,
} from "@harness/executor-manager/contract";
import { promptAndAddSshExecutor } from "@harness/executor-manager/ui";
import type { FsExecutorId, OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService, type RpcClient } from "@harness/rpc";
import { StateSyncClientService, type StateSyncClient } from "@harness/state-sync";
import { AgentPresetStateSyncContract } from "@harness/agent-preset/contract";
import type { ChatPreset } from "@harness/agent-preset/types";
import { Button, ContextMenu, IconButton, Notice } from "@harness/ui-components-base";
import { useOptionalService, useService, useScope } from "@harness/ui-di";
import { UiFilePickerService, type FilePickerSession } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { TabContext } from "@harness/ui-tabs";
import {
  UiWorkspaceManagerService,
  UiWorkspaceService,
  workspaceFolders,
  WorkspaceSettingsSlot,
} from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { createWorkspaceFolderMenu, type WorkspaceFolderMenuContext } from "../menus.ts";
import WorkspaceAgentSelect from "./WorkspaceAgentSelect.vue";

const workspaceService = useService(UiWorkspaceManagerService);
const tab = useOptionalService(TabContext)?.tab;
const pickerScope = useScope();
const gateway = useOptionalService(UiGatewayService);
const localRpc = useService(RpcClientService);
const localStateSync = useService(StateSyncClientService);
const quickInput = useOptionalService(UiQuickInputService);
const notifications = useOptionalService(UiNotificationService);
const presetScope = effectScope();
onScopeDispose(() => presetScope.stop());
const presetClients = new WeakMap<
  StateSyncClientService,
  StateSyncClient<typeof AgentPresetStateSyncContract>
>();

let executorHostSync: StateSyncClient<typeof ExecutorHostStateSyncContract> | undefined;
try {
  executorHostSync = localStateSync.use(ExecutorHostStateSyncContract);
} catch {
  executorHostSync = undefined;
}
let executorHostRpc: RpcClient<typeof ExecutorHostRpcContract> | undefined;
try {
  executorHostRpc = localRpc.use(ExecutorHostRpcContract);
} catch {
  executorHostRpc = undefined;
}

const availableExecutors = computed<readonly ExecutorHostEntry[]>(
  () => executorHostSync?.executors?.items ?? [],
);
const executorInfoById = computed(
  () => new Map<string, ExecutorHostEntry>(availableExecutors.value.map((entry) => [entry.id, entry])),
);
const connectingExecutorIds = reactive(new Set<string>());

const tabWorkspaceId = computed<WorkspaceId | undefined>(() => {
  const descriptor = tab?.descriptor;
  if (descriptor && "workspaceId" in descriptor && typeof descriptor.workspaceId === "string") {
    return brand<WorkspaceId>(descriptor.workspaceId);
  }
  return undefined;
});

const workspaceId = computed(
  () => tabWorkspaceId.value ?? workspaceService.activeWorkspaceId.value,
);

const workspace = computed(
  () =>
    workspaceService.getWorkspace(workspaceId.value) ??
    (tabWorkspaceId.value ? undefined : workspaceService.currentWorkspace.value),
);

const isRemoteWorkspace = computed(() =>
  Boolean(workspace.value && workspaceService.getRemoteInfo(workspace.value.id)),
);
const canAddExecutor = computed(
  () => !isRemoteWorkspace.value && Boolean(quickInput) && Boolean(executorHostRpc),
);

const workspaceRpc = computed(() => {
  const remote = workspace.value && workspaceService.getRemoteInfo(workspace.value.id);
  return remote ? gateway?.scope(remote.harnessId).get(RpcClientService) : localRpc;
});

const workspaceStateSync = computed(() => {
  const remote = workspace.value && workspaceService.getRemoteInfo(workspace.value.id);
  return remote ? gateway?.scope(remote.harnessId).get(StateSyncClientService) : localStateSync;
});

const presetClient = computed(() => {
  const stateSync = workspaceStateSync.value;
  if (!stateSync) return undefined;
  let client = presetClients.get(stateSync);
  if (!client) {
    client = presetScope.run(() => stateSync.use(AgentPresetStateSyncContract))!;
    presetClients.set(stateSync, client);
  }
  return client;
});

const presets = computed<readonly ChatPreset[]>(() => presetClient.value?.presets?.value ?? []);
const loadingPresets = computed(
  () => Boolean(presetClient.value?.presets) && !presetClient.value!.presets!.synced,
);
const presetError = computed(() => (workspaceStateSync.value ? "" : "Remote workspace is not connected."));

const defaultPreset = computed({
  get: () => workspace.value?.defaultPresetId ?? "",
  set: (id: string) => {
    if (workspace.value) {
      workspaceService.updateWorkspace(workspace.value.id, { defaultPresetId: id || undefined });
    }
  },
});

interface FolderRowItem {
  readonly folder: OsFsPath;
  readonly key: string;
  readonly flatIndex: number;
  readonly executorId: FsExecutorId | undefined;
  readonly localIndex: number;
}

interface ExecutorGroupView {
  readonly key: string;
  readonly executorId: FsExecutorId | undefined;
  readonly isLocal: boolean;
  readonly label: string;
  readonly detail?: string;
  readonly status?: ExecutorHostEntry["status"];
  readonly error?: string;
  readonly prefix: string;
  readonly defaultPrefixPlaceholder: string;
  readonly rows: readonly FolderRowItem[];
}

const allFolders = computed(() => workspaceFolders(workspace.value));

const folderRows = computed<readonly FolderRowItem[]>(() => {
  const ws = workspace.value;
  if (!ws) return [];
  const flat = workspaceFolders(ws);
  const pathCounts = new Map<string, number>();
  for (const folder of flat) {
    const key = folder.key;
    pathCounts.set(key, (pathCounts.get(key) ?? 0) + 1);
  }
  const occurrences = new Map<string, number>();
  const rows: FolderRowItem[] = [];
  let flatIndex = 0;
  for (const exec of ws.executors) {
    for (let localIndex = 0; localIndex < exec.folders.length; localIndex++) {
      const folder = exec.folders[localIndex]!;
      const folderKey = folder.key;
      const occurrence = occurrences.get(folderKey) ?? 0;
      occurrences.set(folderKey, occurrence + 1);
      // When a duplicate disappears, its former occurrence may now refer to a different row.
      rows.push({
        folder,
        key: JSON.stringify([ws.id, folderKey, pathCounts.get(folderKey), occurrence]),
        flatIndex,
        executorId: exec.executorId,
        localIndex,
      });
      flatIndex++;
    }
  }
  return rows;
});

const executorGroups = computed<readonly ExecutorGroupView[]>(() => {
  const ws = workspace.value;
  if (!ws) return [];
  const rowsByExecutor = new Map<FsExecutorId | undefined, FolderRowItem[]>();
  for (const row of folderRows.value) {
    let list = rowsByExecutor.get(row.executorId);
    if (!list) {
      list = [];
      rowsByExecutor.set(row.executorId, list);
    }
    list.push(row);
  }
  return ws.executors.map((exec) => {
    const isLocal = exec.executorId === undefined;
    const info = exec.executorId !== undefined ? executorInfoById.value.get(exec.executorId) : undefined;
    return {
      key: exec.executorId ?? "local",
      executorId: exec.executorId,
      isLocal,
      label: isLocal ? "Local" : (info?.label ?? exec.executorId!.replace(/^ssh:/, "")),
      detail: isLocal ? undefined : info?.detail,
      status: isLocal ? undefined : info?.status,
      error: isLocal ? undefined : info?.error,
      prefix: exec.prefix ?? "",
      defaultPrefixPlaceholder: isLocal ? "local" : sanitizeExecutorToolPrefix(exec.executorId!),
      rows: rowsByExecutor.get(exec.executorId) ?? [],
    };
  });
});

const editorRoot = ref<HTMLElement>();
const nameRow = ref<HTMLElement>();
const foldersRow = ref<HTMLElement>();
const agentRow = ref<HTMLElement>();

const focusedKey = ref<string>("");
const hoveredKey = ref<string>("");

const nameDraft = ref("");
const nameError = ref("");
const nameErrorId = useId();

const selectedFolderKey = ref<string | null>(null);
const folderError = ref("");

let pendingFolderEdit: {
  readonly workspaceId: WorkspaceId;
  readonly rowKey: string;
  readonly picker: UiFilePickerService;
  readonly session: FilePickerSession | null;
} | null = null;

function cancelPendingFolderEdit() {
  const pending = pendingFolderEdit;
  if (!pending) return;
  pendingFolderEdit = null;
  if (pending.session && pending.picker.activeSession.value === pending.session) {
    pending.session.resolve(undefined);
  }
}
onScopeDispose(cancelPendingFolderEdit);

type DragState =
  | {
      readonly kind: "folder";
      readonly executorKey: string;
      readonly executorId: FsExecutorId | undefined;
      readonly fromIndex: number;
      readonly rowKey: string;
    }
  | {
      readonly kind: "executor";
      readonly executorKey: string;
      readonly executorId: FsExecutorId | undefined;
      readonly fromIndex: number;
    };

type DropIndicator =
  | { readonly kind: "folder"; readonly rowKey: string; readonly position: "before" | "after" }
  | { readonly kind: "executor"; readonly executorKey: string; readonly position: "before" | "after" };

const dragState = shallowRef<DragState | null>(null);
const dropIndicator = shallowRef<DropIndicator | null>(null);

function clearDrag() {
  dragState.value = null;
  dropIndicator.value = null;
}
const addButtonWrap = ref<HTMLElement>();
const folderMenuModel = createWorkspaceFolderMenu();
const folderMenu = ref<InstanceType<typeof ContextMenu>>();
const folderMenuTarget = shallowRef<{
  context: Pick<WorkspaceFolderMenuContext, "workspaceId" | "folder">;
  key?: string;
  executorId?: FsExecutorId;
}>();
const folderMenuGroups = computed(() => {
  const target = folderMenuTarget.value;
  if (!target || target.context.workspaceId !== workspace.value?.id) return [];
  const index = folderRows.value.findIndex(({ key }) => key === target.key);
  if (target.key !== undefined && index < 0) return [];
  return folderMenuModel.resolve({
    ...target.context,
    edit: () => void editFolder(index),
    remove: () => removeFolder(target.context.folder!, index),
    add: () => addFolder(target.executorId),
  });
});

async function openFolderMenu(
  key: string | undefined,
  executorId: FsExecutorId | undefined,
  event: MouseEvent | KeyboardEvent,
) {
  if (!workspace.value || event.defaultPrevented || (event instanceof KeyboardEvent &&
    (event.isComposing || event.keyCode === 229 ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))))) return;
  if (event.target instanceof HTMLElement && event.target.closest("input, textarea")) return;
  const anchor = event.currentTarget;
  if (!(anchor instanceof HTMLElement)) return;
  const row = folderRows.value.find((row) => row.key === key);
  folderMenuTarget.value = {
    context: { workspaceId: workspace.value.id, folder: row?.folder },
    key,
    executorId: row ? row.executorId : executorId,
  };
  event.preventDefault();
  event.stopPropagation();
  await nextTick();
  folderMenu.value?.show(event instanceof MouseEvent ? event : anchor, anchor);
}

function setRowFocus(key: string) {
  focusedKey.value = key;
  if (key !== "workspace.folders") {
    selectedFolderKey.value = null;
  }
}

function handleRowFocusOut(key: string, rowEl: HTMLElement | undefined, event: FocusEvent) {
  const next = event.relatedTarget as Node | null;
  if (next && rowEl?.contains(next)) {
    return;
  }
  void nextTick(() => {
    const active = document.activeElement;
    if (active && rowEl?.contains(active)) {
      return;
    }
    if (focusedKey.value === key) {
      focusedKey.value = "";
    }
    if (key === "workspace.folders") {
      selectedFolderKey.value = null;
    }
  });
}

function onEditorMouseDown(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (!target?.closest(".vs-setting-item")) {
    focusedKey.value = "";
    selectedFolderKey.value = null;
    if (
      document.activeElement instanceof HTMLElement &&
      editorRoot.value?.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
  }
}

watch(
  () => workspace.value?.id,
  (id) => {
    if (id) workspaceService.activeWorkspaceId.value = id;
    selectedFolderKey.value = null;
    folderError.value = "";
    cancelPendingFolderEdit();
    clearDrag();
  },
  { immediate: true },
);

watch(
  folderRows,
  (rows) => {
    if (!rows.some(({ key }) => key === selectedFolderKey.value)) selectedFolderKey.value = null;
    if (pendingFolderEdit && !rows.some(({ key }) => key === pendingFolderEdit!.rowKey)) {
      cancelPendingFolderEdit();
    }
  },
  { flush: "sync" },
);

watch(
  [() => workspace.value?.id, () => workspace.value?.name],
  ([id, name], [previousId]) => {
    if (id === previousId && nameError.value) return;
    nameDraft.value = name ?? "";
    nameError.value = "";
  },
  { immediate: true },
);

function onNameInput(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  nameDraft.value = value;
  const trimmed = value.trim();
  if (!trimmed) {
    nameError.value = "A workspace name must be provided.";
    return;
  }
  nameError.value = "";
  const ws = workspace.value;
  if (ws && trimmed !== ws.name) {
    workspaceService.updateWorkspace(ws.id, { name: trimmed });
  }
}

function onNameBlur() {
  const ws = workspace.value;
  if (!ws) return;
  nameDraft.value = ws.name;
  nameError.value = "";
}

function focusFolderRow(index: number) {
  const workspaceId = workspace.value?.id;
  const key = folderRows.value[index]?.key;
  void nextTick(() => {
    if (workspace.value?.id !== workspaceId) return;
    const rows = foldersRow.value?.querySelectorAll<HTMLElement>("[data-folder-key]") ?? [];
    const target = Array.from(rows).find((row) => row.dataset.folderKey === key);
    if (target && key !== undefined) {
      target.focus();
      selectedFolderKey.value = key;
      return;
    }
    const fallbackButton =
      addButtonWrap.value?.querySelector<HTMLElement>("button") ??
      foldersRow.value?.querySelector<HTMLElement>(".workspace-executor-action-btn");
    fallbackButton?.focus();
  });
}

async function addFolder(executorId?: FsExecutorId) {
  const ws = workspace.value;
  if (!ws) return;
  const rpc = workspaceRpc.value;
  if (!rpc) {
    folderError.value = "Remote workspace is not connected.";
    return;
  }
  folderError.value = "";
  const targetExec = ws.executors.find((exec) => exec.executorId === executorId);
  const picked = await pickerScope.get(UiFilePickerService).pickFolder({
    title: "Add Folder to Workspace",
    initialPath: targetExec?.folders[0]?.path,
    executorId,
    rpc,
  });
  if (!picked) return;
  if (workspaceService.scope(ws.id).get(UiWorkspaceService).addFolder(picked)) {
    if (workspace.value?.id !== ws.id) return;
    const index = folderRows.value.findIndex(({ folder }) => folder.equals(picked));
    if (index !== -1) focusFolderRow(index);
  } else if (
    workspace.value?.id === ws.id &&
    workspaceFolders(workspaceService.getWorkspace(ws.id)).some((folder) => folder.equals(picked))
  ) {
    folderError.value = "This folder is already in the workspace.";
  }
}

async function addExecutorFlow() {
  const ws = workspace.value;
  if (!ws || !quickInput || !executorHostRpc) return;
  folderError.value = "";
  const used = new Set(ws.executors.map((exec) => exec.executorId));
  const items: Array<{
    id: string;
    label: string;
    executorLabel?: string;
    description?: string;
    detail?: string;
    alwaysShow?: boolean;
  }> = [];
  if (!used.has(undefined)) {
    items.push({ id: "__local__", label: "$(device-desktop) Local", description: "This machine" });
  }
  for (const entry of availableExecutors.value) {
    if (used.has(brand<FsExecutorId>(entry.id))) continue;
    items.push({
      id: entry.id,
      label: `$(remote) ${entry.label}`,
      executorLabel: entry.label,
      description:
        entry.status === "connected"
          ? "connected"
          : entry.source === "ssh-config"
            ? "~/.ssh/config"
            : undefined,
      detail: entry.detail,
    });
  }
  items.push({
    id: "__new_ssh__",
    label: "$(plus) Add New Remote Executor (SSH)…",
    description: "Configure a new SSH host",
    alwaysShow: true,
  });

  const choice = await quickInput.showQuickPick(items, {
    title: "Add Executor to Workspace",
    placeHolder: "Select an executor to add to this workspace",
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!choice || workspace.value?.id !== ws.id) return;

  let targetExecutorId: FsExecutorId | undefined;
  let targetLabel: string;
  if (choice.id === "__local__") {
    targetExecutorId = undefined;
    targetLabel = "Local";
  } else if (choice.id === "__new_ssh__") {
    const created = await promptAndAddSshExecutor(quickInput, executorHostRpc, notifications);
    if (!created || workspace.value?.id !== ws.id) return;
    targetExecutorId = brand<FsExecutorId>(created.id);
    targetLabel = created.label;
  } else {
    targetExecutorId = brand<FsExecutorId>(choice.id);
    targetLabel = choice.executorLabel ?? choice.label;
  }

  const picked = await pickerScope.get(UiFilePickerService).pickFolder({
    title: `Select Folder on ${targetLabel}`,
    confirmLabel: "Add Executor",
    executorId: targetExecutorId,
    rpc: localRpc,
  });
  if (!picked || workspace.value?.id !== ws.id) return;
  const current = workspaceService.getWorkspace(ws.id);
  if (!current) return;
  workspaceService.updateWorkspace(ws.id, {
    executors: [
      ...current.executors,
      {
        ...(targetExecutorId !== undefined ? { executorId: targetExecutorId } : {}),
        folders: [picked],
      },
    ],
  });
}

async function connectExecutor(executorId: FsExecutorId) {
  if (!executorHostRpc || connectingExecutorIds.has(executorId)) return;
  connectingExecutorIds.add(executorId);
  try {
    await executorHostRpc.connect({ executorId: brand<RemoteExecutorId>(executorId) });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (notifications) notifications.error(`Failed to connect executor: ${msg}`);
    else folderError.value = msg;
  } finally {
    connectingExecutorIds.delete(executorId);
  }
}

function removeExecutor(executorId: FsExecutorId | undefined) {
  const ws = workspace.value;
  if (!ws) return;
  folderError.value = "";
  workspaceService.updateWorkspace(ws.id, {
    executors: ws.executors.filter((exec) => exec.executorId !== executorId),
  });
  if (executorGroups.value.length === 0) {
    selectedFolderKey.value = null;
    void nextTick(() => {
      addButtonWrap.value?.querySelector<HTMLElement>("button")?.focus();
    });
  }
}

function onPrefixChange(executorId: FsExecutorId | undefined, event: Event) {
  const ws = workspace.value;
  if (!ws) return;
  const value = (event.target as HTMLInputElement).value;
  workspaceService.updateWorkspace(ws.id, {
    executors: ws.executors.map((exec) =>
      exec.executorId === executorId ? { ...exec, prefix: value } : exec,
    ),
  });
}

const activeDragRestores = new Set<() => void>();
const interactiveDragRestore = new WeakMap<HTMLElement, () => void>();
onScopeDispose(() => {
  for (const restore of activeDragRestores) restore();
  activeDragRestores.clear();
});

function canDragExecutor(): boolean {
  return executorGroups.value.length > 1;
}

function canDragFolder(executorKey: string): boolean {
  return (executorGroups.value.find((group) => group.key === executorKey)?.rows.length ?? 0) > 1;
}

function onDraggableMouseDown(
  event: MouseEvent,
  canDrag: () => boolean,
  interactiveSelector: string,
) {
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return;
  interactiveDragRestore.get(el)?.();
  if (!canDrag()) return;
  if (event.target instanceof HTMLElement && event.target.closest(interactiveSelector)) {
    el.draggable = false;
    const restore = () => {
      window.removeEventListener("mouseup", restore);
      activeDragRestores.delete(restore);
      interactiveDragRestore.delete(el);
      el.draggable = canDrag();
    };
    interactiveDragRestore.set(el, restore);
    activeDragRestores.add(restore);
    window.addEventListener("mouseup", restore, { once: true });
  }
}

function reorderInsertIndex(
  fromIndex: number,
  toIndex: number,
  position: "before" | "after",
): number {
  const rawInsert = position === "before" ? toIndex : toIndex + 1;
  return fromIndex < rawInsert ? rawInsert - 1 : rawInsert;
}

function reorderArray<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number,
  position: "before" | "after",
): T[] | undefined {
  if (fromIndex < 0 || fromIndex >= items.length || toIndex < 0 || toIndex >= items.length) {
    return undefined;
  }
  const insertIndex = reorderInsertIndex(fromIndex, toIndex, position);
  if (insertIndex === fromIndex) return undefined;
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(insertIndex, 0, moved!);
  return next;
}

function pointerDropPosition(event: DragEvent): "before" | "after" {
  const target = event.currentTarget as HTMLElement | null;
  if (!target) return "before";
  const rect = target.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
}

function onFolderDragStart(group: ExecutorGroupView, row: FolderRowItem, event: DragEvent) {
  event.stopPropagation();
  if (
    group.rows.length <= 1 ||
    (event.target instanceof HTMLElement && event.target.closest("button, input"))
  ) {
    event.preventDefault();
    return;
  }
  dragState.value = {
    kind: "folder",
    executorKey: group.key,
    executorId: group.executorId,
    fromIndex: row.localIndex,
    rowKey: row.key,
  };
  dropIndicator.value = null;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", row.folder.display);
  }
}

function onFolderDragOver(group: ExecutorGroupView, row: FolderRowItem, event: DragEvent) {
  const drag = dragState.value;
  if (!drag || drag.kind !== "folder") return;
  event.stopPropagation();
  if (drag.executorKey !== group.key) {
    dropIndicator.value = null;
    return;
  }
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const position = pointerDropPosition(event);
  if (reorderInsertIndex(drag.fromIndex, row.localIndex, position) === drag.fromIndex) {
    dropIndicator.value = null;
    return;
  }
  dropIndicator.value = {
    kind: "folder",
    rowKey: row.key,
    position,
  };
}

function onFolderDrop(group: ExecutorGroupView, row: FolderRowItem, event: DragEvent) {
  const drag = dragState.value;
  if (!drag || drag.kind !== "folder") return;
  event.stopPropagation();
  if (drag.executorKey !== group.key) {
    clearDrag();
    return;
  }
  event.preventDefault();
  const position = pointerDropPosition(event);
  const ws = workspace.value;
  const exec = ws?.executors.find((item) => item.executorId === group.executorId);
  const next = exec ? reorderArray(exec.folders, drag.fromIndex, row.localIndex, position) : undefined;
  clearDrag();
  if (ws && next) {
    workspaceService.updateWorkspace(ws.id, {
      executors: ws.executors.map((item) =>
        item.executorId === group.executorId ? { ...item, folders: next } : item,
      ),
    });
  }
}

function onExecutorDragStart(group: ExecutorGroupView, groupIndex: number, event: DragEvent) {
  if (
    executorGroups.value.length <= 1 ||
    (event.target instanceof HTMLElement && event.target.closest("input, button, label"))
  ) {
    event.preventDefault();
    return;
  }
  dragState.value = {
    kind: "executor",
    executorKey: group.key,
    executorId: group.executorId,
    fromIndex: groupIndex,
  };
  dropIndicator.value = null;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", group.label);
  }
}

function onExecutorDragOver(group: ExecutorGroupView, groupIndex: number, event: DragEvent) {
  const drag = dragState.value;
  if (!drag) return;
  if (drag.kind !== "executor") {
    dropIndicator.value = null;
    return;
  }
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const position = pointerDropPosition(event);
  if (reorderInsertIndex(drag.fromIndex, groupIndex, position) === drag.fromIndex) {
    dropIndicator.value = null;
    return;
  }
  dropIndicator.value = {
    kind: "executor",
    executorKey: group.key,
    position,
  };
}

function onExecutorDrop(group: ExecutorGroupView, groupIndex: number, event: DragEvent) {
  const drag = dragState.value;
  if (!drag || drag.kind !== "executor") return;
  event.preventDefault();
  const position = pointerDropPosition(event);
  const ws = workspace.value;
  const nextExecutors = ws
    ? reorderArray(ws.executors, drag.fromIndex, groupIndex, position)
    : undefined;
  clearDrag();
  if (ws && nextExecutors) {
    workspaceService.updateWorkspace(ws.id, { executors: nextExecutors });
  }
}

function onContainerDragLeave(event: DragEvent) {
  const container = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (container && related && container.contains(related)) return;
  dropIndicator.value = null;
}

async function editFolder(index: number) {
  const ws = workspace.value;
  const row = folderRows.value[index];
  if (!ws || !row) return;
  const rpc = workspaceRpc.value;
  if (!rpc) {
    folderError.value = "Remote workspace is not connected.";
    return;
  }
  folderError.value = "";
  selectedFolderKey.value = row.key;
  cancelPendingFolderEdit();
  const picker = pickerScope.get(UiFilePickerService);
  const pickPromise = picker.pickFolder({
    title: "Change Workspace Folder",
    initialPath: row.folder.path,
    executorId: row.executorId,
    rpc,
    confirmLabel: "Select Folder",
  });
  const pending = {
    workspaceId: ws.id,
    rowKey: row.key,
    picker,
    session: picker.activeSession.value,
  };
  pendingFolderEdit = pending;
  const picked = await pickPromise;
  if (pendingFolderEdit === pending) pendingFolderEdit = null;
  if (!picked || workspace.value?.id !== ws.id) return;
  const currentIndex = folderRows.value.findIndex(({ key }) => key === row.key);
  if (currentIndex === -1) return;
  const currentRow = folderRows.value[currentIndex]!;
  if (currentRow.folder.equals(picked)) return;
  if (allFolders.value.some((item, idx) => idx !== currentIndex && item.equals(picked))) {
    folderError.value = "This folder is already in the workspace.";
    focusFolderRow(currentIndex);
    return;
  }
  const currentWs = workspaceService.getWorkspace(ws.id);
  if (!currentWs) return;
  workspaceService.updateWorkspace(ws.id, {
    executors: currentWs.executors.map((exec) =>
      exec.executorId === currentRow.executorId
        ? {
            ...exec,
            folders: exec.folders.map((folder, idx) =>
              idx === currentRow.localIndex ? picked : folder,
            ),
          }
        : exec,
    ),
  });
  focusFolderRow(currentIndex);
}

function removeFolder(folder: OsFsPath, index: number) {
  const ws = workspace.value;
  if (!ws) return;
  folderError.value = "";
  workspaceService.scope(ws.id).get(UiWorkspaceService).removeFolder(folder);
  const remainingCount = folderRows.value.length;
  if (remainingCount > 0) {
    focusFolderRow(Math.min(index, remainingCount - 1));
  } else {
    selectedFolderKey.value = null;
    void nextTick(() => {
      const fallbackButton =
      addButtonWrap.value?.querySelector<HTMLElement>("button") ??
      foldersRow.value?.querySelector<HTMLElement>(".workspace-executor-action-btn");
    fallbackButton?.focus();
    });
  }
}

function onFolderRowKeydown(index: number, folder: OsFsPath, event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.target !== event.currentTarget || event.ctrlKey || event.metaKey ||
    event.altKey || event.shiftKey) return;
  const ws = workspace.value;
  if (!ws) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    if (index + 1 < folderRows.value.length) {
      focusFolderRow(index + 1);
    }
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    if (index - 1 >= 0) {
      focusFolderRow(index - 1);
    }
    return;
  }
  if (event.key === "Enter" || event.key === "F2") {
    event.preventDefault();
    void editFolder(index);
    return;
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    removeFolder(folder, index);
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    selectedFolderKey.value = null;
    (event.currentTarget as HTMLElement | null)?.blur();
  }
}
</script>

<template>
  <section
    ref="editorRoot"
    class="panel-fill vs-settings-editor"
    aria-label="Workspace settings"
    @mousedown="onEditorMouseDown"
  >
    <div v-if="workspace" class="vs-settings-scroll">
      <div class="vs-settings-tree-container">
        <div
          ref="nameRow"
          class="vs-setting-item vs-setting-item-text"
          :class="{
            'invalid-input': !!nameError,
            focused: focusedKey === 'workspace.name',
            mouseover: hoveredKey === 'workspace.name',
          }"
          @mousedown="setRowFocus('workspace.name')"
          @focusin="setRowFocus('workspace.name')"
          @focusout="handleRowFocusOut('workspace.name', nameRow, $event)"
          @mouseenter="hoveredKey = 'workspace.name'"
          @mouseleave="hoveredKey === 'workspace.name' && (hoveredKey = '')"
        >
          <div class="vs-setting-title">
            <span class="vs-setting-category">Workspace: </span>
            <span class="vs-setting-label">Name</span>
          </div>
          <div class="vs-setting-description">
            The display name of this workspace shown in the Conversations tree and editor tab.
          </div>
          <div class="vs-setting-value">
            <div class="vs-setting-control vs-setting-control-text" @mousedown.stop>
              <input
                :value="nameDraft"
                type="text"
                class="vs-input"
                :class="{ invalid: !!nameError }"
                aria-label="Workspace name"
                :aria-invalid="nameError ? 'true' : undefined"
                :aria-describedby="nameError ? nameErrorId : undefined"
                spellcheck="false"
                autocomplete="off"
                @focus="setRowFocus('workspace.name')"
                @input="onNameInput"
                @blur="onNameBlur"
              />
              <div v-if="nameError" :id="nameErrorId" class="vs-validation-message static" role="status">
                {{ nameError }}
              </div>
            </div>
          </div>
        </div>

        <div
          ref="foldersRow"
          class="vs-setting-item vs-setting-item-list"
          :class="{
            'invalid-input': !!folderError,
            focused: focusedKey === 'workspace.folders',
            mouseover: hoveredKey === 'workspace.folders',
          }"
          @mousedown="setRowFocus('workspace.folders')"
          @focusin="setRowFocus('workspace.folders')"
          @focusout="handleRowFocusOut('workspace.folders', foldersRow, $event)"
          @mouseenter="hoveredKey = 'workspace.folders'"
          @mouseleave="hoveredKey === 'workspace.folders' && (hoveredKey = '')"
        >
          <div class="vs-setting-title">
            <span class="vs-setting-category">Workspace: </span>
            <span class="vs-setting-label">Executors</span>
          </div>
          <div class="vs-setting-description">
            Executors configured for this workspace. Each executor has one or more folders; the
            first folder is its primary working directory.
          </div>
          <div class="vs-setting-value">
            <div class="vs-setting-control vs-setting-control-list" @mousedown.stop>
              <div class="workspace-executor-groups" @dragleave="onContainerDragLeave">
                <div v-if="executorGroups.length === 0" class="workspace-executor-empty">
                  No executors configured.
                </div>
                <div
                  v-for="(group, groupIndex) in executorGroups"
                  :key="group.key"
                  class="workspace-executor-group"
                  :class="{
                    'is-dragging': dragState?.kind === 'executor' && dragState.executorKey === group.key,
                    'drop-before':
                      dropIndicator?.kind === 'executor' &&
                      dropIndicator.executorKey === group.key &&
                      dropIndicator.position === 'before',
                    'drop-after':
                      dropIndicator?.kind === 'executor' &&
                      dropIndicator.executorKey === group.key &&
                      dropIndicator.position === 'after',
                  }"
                  @dragover="onExecutorDragOver(group, groupIndex, $event)"
                  @drop="onExecutorDrop(group, groupIndex, $event)"
                >
                  <div
                    class="workspace-executor-header"
                    :class="{ 'is-draggable': executorGroups.length > 1 }"
                    :draggable="executorGroups.length > 1"
                    @mousedown="onDraggableMouseDown($event, canDragExecutor, 'input, button, label')"
                    @dragstart="onExecutorDragStart(group, groupIndex, $event)"
                    @dragend="clearDrag"
                  >
                    <div class="workspace-executor-title">
                      <span
                        v-if="executorGroups.length > 1"
                        class="i-codicon-gripper workspace-executor-drag-handle"
                        aria-hidden="true"
                      />
                      <span
                        :class="group.isLocal ? 'i-codicon-device-desktop' : 'i-codicon-remote'"
                        class="workspace-executor-icon"
                        aria-hidden="true"
                      />
                      <span class="workspace-executor-name">{{ group.label }}</span>
                      <span v-if="group.detail" class="workspace-executor-detail">{{ group.detail }}</span>
                      <template v-if="!group.isLocal && group.executorId">
                        <span
                          v-if="group.status === 'connected'"
                          class="workspace-executor-status is-connected"
                        >
                          <span class="workspace-executor-status-dot" aria-hidden="true" />
                          Connected
                        </span>
                        <span
                          v-else-if="group.status === 'connecting' || connectingExecutorIds.has(group.executorId)"
                          class="workspace-executor-status is-connecting"
                        >
                          <span class="workspace-executor-status-dot" aria-hidden="true" />
                          Connecting…
                        </span>
                        <button
                          v-else-if="executorHostRpc"
                          type="button"
                          class="workspace-executor-connect-btn"
                          @click="connectExecutor(group.executorId)"
                        >
                          {{ group.status === "error" ? "Retry" : "Connect" }}
                        </button>
                      </template>
                    </div>
                    <div class="workspace-executor-controls">
                      <button
                        type="button"
                        class="workspace-executor-action-btn"
                        :title="`Add folder to ${group.label}`"
                        @click="addFolder(group.executorId)"
                      >
                        <span class="i-codicon-plus workspace-executor-action-icon" aria-hidden="true" />
                        <span>Add Folder…</span>
                      </button>
                      <label
                        v-if="executorGroups.length > 1"
                        class="workspace-executor-prefix"
                        title="Tool name prefix when multiple executors are active"
                      >
                        <span class="workspace-executor-prefix-label">Prefix</span>
                        <input
                          type="text"
                          class="vs-input workspace-executor-prefix-input"
                          :value="group.prefix"
                          :placeholder="group.defaultPrefixPlaceholder"
                          :aria-label="`Tool prefix for ${group.label}`"
                          spellcheck="false"
                          autocomplete="off"
                          @focus="setRowFocus('workspace.folders')"
                          @change="onPrefixChange(group.executorId, $event)"
                          @keydown.enter="($event.target as HTMLInputElement).blur()"
                          @dragstart.stop.prevent
                        />
                      </label>
                      <IconButton
                        icon="i-codicon-trash"
                        :label="`Remove executor ${group.label}`"
                        @click="removeExecutor(group.executorId)"
                      />
                    </div>
                  </div>

                  <div v-if="group.error" class="workspace-executor-error" role="status">
                    {{ group.error }}
                  </div>

                  <div
                    class="vs-setting-list-widget"
                    role="list"
                    :aria-label="executorGroups.length === 1 ? 'Workspace folders' : `${group.label} folders`"
                    @contextmenu="openFolderMenu(undefined, group.executorId, $event)"
                  >
                    <div
                      v-for="row in group.rows"
                      :key="row.key"
                      class="vs-setting-list-row"
                      :class="{
                        selected: selectedFolderKey === row.key,
                        'is-draggable': group.rows.length > 1,
                        'is-dragging': dragState?.kind === 'folder' && dragState.rowKey === row.key,
                        'drop-before':
                          dropIndicator?.kind === 'folder' &&
                          dropIndicator.rowKey === row.key &&
                          dropIndicator.position === 'before',
                        'drop-after':
                          dropIndicator?.kind === 'folder' &&
                          dropIndicator.rowKey === row.key &&
                          dropIndicator.position === 'after',
                      }"
                      role="listitem"
                      :data-folder-key="row.key"
                      :draggable="group.rows.length > 1"
                      :tabindex="
                        selectedFolderKey === row.key || (selectedFolderKey === null && row.flatIndex === 0)
                          ? 0
                          : -1
                      "
                      @mousedown="onDraggableMouseDown($event, () => canDragFolder(group.key), 'button, input')"
                      @focus="
                        setRowFocus('workspace.folders');
                        selectedFolderKey = row.key;
                      "
                      @click="selectedFolderKey = row.key"
                      @dblclick="editFolder(row.flatIndex)"
                      @contextmenu="openFolderMenu(row.key, row.executorId, $event)"
                      @keydown="openFolderMenu(row.key, row.executorId, $event); onFolderRowKeydown(row.flatIndex, row.folder, $event)"
                      @dragstart="onFolderDragStart(group, row, $event)"
                      @dragover="onFolderDragOver(group, row, $event)"
                      @drop="onFolderDrop(group, row, $event)"
                      @dragend.stop="clearDrag"
                    >
                      <span
                        v-if="group.rows.length > 1"
                        class="i-codicon-gripper workspace-drag-handle"
                        aria-hidden="true"
                      />
                      <span class="i-codicon-folder workspace-folder-icon" aria-hidden="true" />
                      <span class="vs-setting-list-value">{{ row.folder.display }}</span>
                      <span v-if="row.localIndex === 0" class="vs-setting-list-sibling">primary</span>
                      <div class="vs-setting-list-actions">
                        <IconButton
                          icon="i-codicon-edit"
                          :label="`Edit folder ${row.folder.display}`"
                          @click.stop="editFolder(row.flatIndex)"
                        />
                        <IconButton
                          icon="i-codicon-close"
                          :label="`Remove folder ${row.folder.display}`"
                          @click.stop="removeFolder(row.folder, row.flatIndex)"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div v-if="folderError" class="vs-validation-message static" role="status">
                {{ folderError }}
              </div>
              <div
                v-if="canAddExecutor || executorGroups.length === 0"
                ref="addButtonWrap"
                class="vs-setting-list-new-row"
              >
                <Button
                  v-if="canAddExecutor"
                  variant="secondary"
                  class="vs-setting-list-add-btn"
                  @click="addExecutorFlow"
                >
                  <span class="i-codicon-remote workspace-add-executor-icon" aria-hidden="true" />
                  <span>Add Executor…</span>
                </Button>
                <Button
                  v-else
                  variant="secondary"
                  class="vs-setting-list-add-btn"
                  @click="addFolder()"
                >
                  <span class="i-codicon-plus workspace-add-executor-icon" aria-hidden="true" />
                  <span>Add Folder…</span>
                </Button>
              </div>
            </div>
          </div>
        </div>

        <div
          ref="agentRow"
          class="vs-setting-item vs-setting-item-enum"
          :class="{ focused: focusedKey === 'workspace.defaultPreset' }"
          @mousedown="setRowFocus('workspace.defaultPreset')"
          @focusin="setRowFocus('workspace.defaultPreset')"
          @focusout="handleRowFocusOut('workspace.defaultPreset', agentRow, $event)"
        >
          <div class="vs-setting-title">
            <span class="vs-setting-category">Workspace: </span>
            <span class="vs-setting-label">Default Coding Agent</span>
          </div>
          <div class="vs-setting-description">
            The coding agent used for new conversations in this workspace.
          </div>
          <div class="vs-setting-value">
            <WorkspaceAgentSelect
              :key="workspace.id"
              v-model="defaultPreset"
              :presets="presets"
              :loading="loadingPresets"
            />
          </div>
          <Notice v-if="presetError" severity="error" class="workspace-agent-error">
            {{ presetError }}
          </Notice>
        </div>

        <WorkspaceSettingsSlot :workspace-id="workspace.id" />
      </div>
    </div>
    <Notice v-else class="workspace-unavailable">This workspace is no longer available.</Notice>
    <ContextMenu ref="folderMenu" label="Workspace folder actions" :groups="folderMenuGroups"
      :on-error="(error) => { folderError = error instanceof Error ? error.message : String(error); }" />
  </section>
</template>

<style scoped>
.workspace-unavailable {
  margin: 24px 38px;
}

.workspace-agent-error {
  margin-top: 6px;
}

.workspace-agent-retry {
  padding: 0 4px;
  color: var(--accent);
}

.vs-settings-editor {
  background: var(--bg);
}

.vs-settings-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.vs-settings-tree-container {
  max-width: 1400px;
  margin: 0 auto;
  padding: 14px 24px 32px;
  box-sizing: border-box;
}

.vs-settings-editor :deep(.vs-setting-item) {
  position: relative;
  padding: 12px 14px 18px;
  line-height: 1.4em;
  outline-offset: -1px;
}

.vs-settings-editor :deep(.vs-setting-item.vs-setting-item-list) {
  padding-bottom: 26px;
}

.vs-settings-editor :deep(.vs-setting-item:not(.focused):hover) {
  background-color: #ffffff07;
}

:global(:root[data-theme="light"]) .vs-settings-editor .vs-setting-item:not(.focused):hover {
  background-color: #00000007;
}

.vs-settings-editor :deep(.vs-setting-item.focused) {
  background-color: #ffffff0c;
}

:global(:root[data-theme="light"]) .vs-settings-editor .vs-setting-item.focused {
  background-color: #0000000a;
}

.vs-settings-editor :deep(.vs-setting-title) {
  display: inline-block;
  padding-bottom: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.vs-settings-editor :deep(.vs-setting-category),
.vs-settings-editor :deep(.vs-setting-label) {
  font-weight: 600;
  color: var(--strong);
  user-select: text;
}

.vs-settings-editor :deep(.vs-setting-category) {
  opacity: 0.9;
}

.vs-settings-editor :deep(.vs-setting-label) {
  margin-right: 7px;
}

.vs-settings-editor :deep(.vs-setting-description) {
  margin-top: -1px;
  color: var(--fg);
  opacity: 0.9;
  user-select: text;
}

.vs-settings-editor :deep(.vs-setting-description code) {
  line-height: 15px;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 11px;
  color: var(--muted);
  background-color: var(--raised);
  padding: 1px 3px;
  border-radius: 4px;
  border: 1px solid var(--border);
}

.vs-settings-editor :deep(.vs-setting-value) {
  margin-top: 9px;
  display: flex;
}

.vs-settings-editor :deep(.vs-setting-control) {
  position: relative;
}

.vs-settings-editor :deep(.vs-setting-control-text) {
  width: 420px;
  max-width: 100%;
}

.vs-settings-editor :deep(.vs-setting-control-list) {
  width: 100%;
  max-width: 640px;
}

.vs-settings-editor :deep(.vs-setting-control-multiline) {
  width: 100%;
  max-width: 640px;
}

.vs-settings-editor :deep(.vs-input) {
  display: block;
  box-sizing: border-box;
  width: 100%;
  height: 26px;
  padding: 4px 6px;
  border-radius: 4px;
  background-color: var(--input);
  color: var(--fg);
  border: 1px solid var(--control-border);
  font: inherit;
}

.vs-settings-editor :deep(.vs-input:focus) {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.vs-settings-editor :deep(.vs-input.invalid) {
  border-color: var(--error-border);
  outline-color: var(--error-border);
}

.vs-settings-editor :deep(.vs-textarea) {
  height: auto;
  min-height: 140px;
  line-height: 1.5;
  resize: vertical;
}

.vs-validation-message {
  position: absolute;
  left: 0;
  width: 100%;
  padding: 5px 6px;
  box-sizing: border-box;
  margin-top: -1px;
  z-index: 2;
  font-size: 12px;
  line-height: 17px;
  background-color: var(--error-bg);
  color: var(--error-fg);
  border: 1px solid var(--error-border);
}

.vs-validation-message.static {
  position: static;
  margin-top: 4px;
}

.vs-setting-list-widget {
  padding: 2px 0;
}

.vs-setting-list-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  max-height: 26px;
  line-height: 26px;
  padding: 0 6px 0 22px;
  cursor: pointer;
  user-select: none;
  outline: none;
}

.vs-setting-list-row:hover {
  background-color: var(--hover);
  color: var(--fg);
}

.vs-setting-list-row.selected:focus {
  background-color: var(--active-selection);
  color: var(--strong);
}

.vs-setting-list-row.selected:not(:focus) {
  background-color: var(--selected);
  color: var(--strong);
}

.vs-setting-list-row:hover,
.vs-setting-list-row.selected,
.vs-setting-list-row:focus-within {
  padding-right: 48px;
}

.vs-setting-list-row.is-draggable {
  cursor: grab;
}

.vs-setting-list-row.is-draggable:active {
  cursor: grabbing;
}

.vs-setting-list-row.is-dragging,
.workspace-executor-group.is-dragging {
  opacity: 0.45;
}

.vs-setting-list-row.drop-before::before,
.workspace-executor-group.drop-before::before,
.vs-setting-list-row.drop-after::after,
.workspace-executor-group.drop-after::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--selection-border);
  pointer-events: none;
  z-index: 2;
}

.vs-setting-list-row.drop-before::before,
.workspace-executor-group.drop-before::before {
  top: 0;
}

.vs-setting-list-row.drop-after::after,
.workspace-executor-group.drop-after::after {
  bottom: 0;
}

.workspace-drag-handle {
  position: absolute;
  left: 5px;
  font-size: 12px;
  color: var(--muted);
  opacity: 0.28;
  transition: opacity 0.1s ease;
  pointer-events: none;
}

.vs-setting-list-row:hover .workspace-drag-handle,
.vs-setting-list-row.selected .workspace-drag-handle,
.vs-setting-list-row:focus-within .workspace-drag-handle {
  opacity: 0.85;
}

.workspace-folder-icon {
  font-size: 13px;
  color: var(--muted);
  flex: none;
}

.vs-setting-list-row.selected:focus .workspace-folder-icon {
  color: inherit;
  opacity: 0.85;
}

.vs-setting-list-value {
  display: inline-block;
  flex: 0 1 auto;
  min-width: 0;
  line-height: 26px;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 12px;
}

.vs-setting-list-sibling {
  flex: none;
  font-size: 10px;
  line-height: 16px;
  padding: 0 5px;
  border-radius: 3px;
  background-color: rgba(130, 130, 130, 0.14);
  color: var(--muted);
  white-space: pre;
}

.vs-setting-list-row.selected:focus .vs-setting-list-sibling {
  background-color: rgba(255, 255, 255, 0.16);
  color: inherit;
}

.vs-setting-list-actions {
  display: none;
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  align-items: center;
  gap: 2px;
}

.vs-setting-list-row:hover .vs-setting-list-actions,
.vs-setting-list-row.selected .vs-setting-list-actions,
.vs-setting-list-row:focus-within .vs-setting-list-actions {
  display: flex;
}

.vs-setting-list-actions :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
  font-size: 14px;
}

.vs-setting-list-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: initial;
  min-width: initial;
  height: 24px;
  padding: 3px 8px;
  font-size: 12px;
  line-height: 16px;
}

.workspace-add-executor-icon {
  font-size: 13px;
  flex: none;
}

.workspace-executor-groups {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  overflow: hidden;
  background: var(--input);
}

.workspace-executor-empty {
  padding: 8px 10px;
  font-size: 12px;
  color: var(--muted);
}

.workspace-executor-group {
  position: relative;
}

.workspace-executor-group + .workspace-executor-group {
  border-top: 1px solid var(--border);
}

.workspace-executor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  min-height: 28px;
  padding: 2px 6px 2px 8px;
  background: rgba(130, 130, 130, 0.06);
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  outline: none;
  user-select: none;
}

.workspace-executor-header.is-draggable {
  cursor: grab;
}

.workspace-executor-header.is-draggable:active {
  cursor: grabbing;
}

.workspace-executor-drag-handle {
  font-size: 12px;
  color: var(--muted);
  opacity: 0.4;
  transition: opacity 0.1s ease;
  flex: none;
}

.workspace-executor-header:hover .workspace-executor-drag-handle {
  opacity: 0.9;
}

.workspace-executor-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.workspace-executor-icon {
  font-size: 14px;
  color: var(--muted);
  flex: none;
}

.workspace-executor-name {
  font-weight: 600;
  color: var(--strong);
  font-size: 12px;
}

.workspace-executor-detail {
  color: var(--muted);
  font-size: 11px;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-executor-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
}

.workspace-executor-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--muted);
  flex: none;
}

.workspace-executor-status.is-connected {
  color: var(--muted);
}

.workspace-executor-status.is-connected .workspace-executor-status-dot {
  background: var(--success, #3fb950);
}

.workspace-executor-connect-btn {
  font-size: 11px;
  line-height: 18px;
  padding: 1px 6px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
}

.workspace-executor-connect-btn:hover {
  background: var(--hover);
}

.workspace-executor-connect-btn:focus-visible,
.workspace-executor-action-btn:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.workspace-executor-controls {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.workspace-executor-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 6px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
  white-space: nowrap;
}

.workspace-executor-action-btn:hover {
  background: var(--hover);
  color: var(--fg);
}

.workspace-executor-action-icon {
  font-size: 12px;
  flex: none;
}

.workspace-executor-controls :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
  font-size: 14px;
}

.workspace-executor-prefix {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 2px;
  cursor: default;
}

.workspace-executor-prefix-label {
  font-size: 11px;
  color: var(--muted);
}

.workspace-executor-prefix-input {
  width: 84px;
  height: 20px;
  padding: 1px 5px;
  font-size: 11px;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  user-select: text;
}

.workspace-executor-error {
  font-size: 11px;
  color: var(--error-fg);
  padding: 4px 8px 2px;
}

.vs-setting-list-new-row {
  margin-top: 8px;
}
</style>

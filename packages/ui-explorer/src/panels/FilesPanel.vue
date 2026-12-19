<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: Explorer, ExplorerTree, ContextMenu, Pane, ActionBar, ProgressBar
  Adaptation: Workspace-scoped file commands with retryable read errors, retained
  inline drafts, edited-item focus and view-owned deletion confirmations. Compact pane-header
  actions follow VS Code 1f8d8b21a2e98baccf533e6f453156b0a323ea84 paneview.css.
-->
<script setup lang="ts">
import { computed, nextTick, onScopeDispose, reactive, ref, shallowRef, useId, watch, watchEffect } from "vue";
import { brand } from "@harness/brand";
import {
  ExecutorHostStateSyncContract,
  type ExecutorHostEntry,
} from "@harness/executor-manager/contract";
import { FsService, type FsExecutorId, type OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService, type StateSyncClient } from "@harness/state-sync";
import { Button, ContextMenu, IconButton, Notice } from "@harness/ui-components-base";
import { useOptionalService, useScope, useService } from "@harness/ui-di";
import { openFileEditorTab, UiEditorService } from "@harness/ui-editor";
import { UiFileDecorationsService } from "@harness/ui-file-decorations";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { Tree, type ContextMenuAnchor, type TreeAction, type TreeNode } from "@harness/ui-components-tree";
import { UiTabsService } from "@harness/ui-tabs";
import {
  parseWorkspaceNodeId,
  UiWorkspaceService,
  workspaceFolders,
  workspaceNodeId,
  type WorkspaceEntry,
} from "@harness/ui-workspace";
import type { FileMenuContext, FileMenuTarget } from "../menus.ts";
import { UiExplorerService } from "../service.ts";

const explorer = useService(UiExplorerService);
const workspace = useService(UiWorkspaceService);
const fs = useService(FsService);
const pickerScope = useScope();
const gateway = useOptionalService(UiGatewayService);
const localRpc = useOptionalService(RpcClientService);
const localStateSync = useOptionalService(StateSyncClientService);
const quickInput = useOptionalService(UiQuickInputService);
const sessions = useService(UiSessionManagerService);
const tabs = useService(UiTabsService);
const editor = useService(UiEditorService);
const fileDecorations = useOptionalService(UiFileDecorationsService);
const fileIcons = useService(UiFileIconsService);
const notifications = useService(UiNotificationService);

let executorHostSync: StateSyncClient<typeof ExecutorHostStateSyncContract> | undefined;
if (localStateSync) {
  try {
    executorHostSync = localStateSync.use(ExecutorHostStateSyncContract);
  } catch {
    executorHostSync = undefined;
  }
}
const executorLabelById = computed(() => {
  const entries: readonly ExecutorHostEntry[] = executorHostSync?.executors?.items ?? [];
  return new Map<string, string>(entries.map((entry) => [entry.id, entry.label]));
});
function formatExecutorLabel(executorId: FsExecutorId): string {
  return executorLabelById.value.get(executorId) ?? executorId.replace(/^ssh:/, "");
}

const viewport = ref<HTMLElement>();
const tree = ref<InstanceType<typeof Tree>>();
const treeHeight = ref(0);
const focusedId = ref<string>();
const isMac = navigator.platform.includes("Mac");

type FileTarget = FileMenuTarget;
type CreateAction = "new-file" | "new-folder";
type NameAction = CreateAction | "rename";
const nameLabels: Record<NameAction, string> = {
  "new-file": "New file name",
  "new-folder": "New folder name",
  rename: "Rename to",
};
const editing = shallowRef<{ action: NameAction; target: FileTarget; rowId: string }>();
const submitting = shallowRef<typeof editing.value>();
const revealAfterEdit = shallowRef<{ id: string; state: typeof treeState.value; activation: number }>();
const draftName = ref("");
const nameError = ref("");
const nameErrorId = useId();
const menu = shallowRef<{ context: Pick<FileMenuContext, "target" | "treeContextId">; label: string }>();
const contextMenu = ref<InstanceType<typeof ContextMenu>>();
const menuOpen = ref(false);
const pendingDelete = shallowRef<{
  target: FileTarget;
  contextId: string;
  controller: AbortController;
}>();
onScopeDispose(() => pendingDelete.value?.controller.abort());

const currentWorkspace = workspace.currentWorkspace;
const folderActionLabel = computed(() =>
  currentWorkspace.value ? "Add Folder to Workspace" : "Open Folder",
);
const roots = computed(() =>
  currentWorkspace.value ? workspaceFolders(currentWorkspace.value) : workspace.activeRoots.value,
);
const rootByKey = computed(() => new Map(roots.value.map((root) => [root.key, root])));
const hasRoot = (candidate: OsFsPath) => rootByKey.value.has(candidate.key);
const treeContextId = computed(() => {
  const current = currentWorkspace.value;
  return current ? `workspace:${current.id}` : `session:${sessions.current.value?.id ?? ""}`;
});
const treeState = computed(() => explorer.getFileTreeState(treeContextId.value, roots.value));
let activation = 0;
watch(treeContextId, () => { activation++; }, { flush: "sync" });
onScopeDispose(() => { activation++; });

const expandedIds = computed({
  get: () => treeState.value.expandedIds,
  set: (ids: string[]) => {
    treeState.value.expandedIds = ids;
  },
});
const expandedSet = computed(() => new Set(expandedIds.value));

const selectedIds = computed({
  get: () => treeState.value.selectedIds,
  set: (ids: string[]) => {
    treeState.value.selectedIds = ids;
    const target = getTarget(ids[0]);
    if (target && !target.isDirectory) {
      void openFileEditorTab(tabs, editor, { path: target.path, preview: true });
    }
  },
});

watch(
  selectedIds,
  async (ids) => {
    const owner = activation;
    await nextTick();
    if (owner === activation && ids === selectedIds.value && ids[0]) tree.value?.focus(ids[0]);
  },
  { immediate: true, flush: "post" },
);

watch([treeState, roots], ([state, folders], [previousState]) => {
  if (state !== previousState) {
    focusedId.value = undefined;
    editing.value = undefined;
    revealAfterEdit.value = undefined;
    menuOpen.value = false;
    menu.value = undefined;
    return;
  }
  if (editing.value && !folders.some((folder) => folder.equals(editing.value!.target.root))) {
    cancelEdit(false);
  }
  if (
    menu.value?.context.target &&
    !folders.some((folder) => folder.equals(menu.value!.context.target!.root))
  ) {
    menuOpen.value = false;
    menu.value = undefined;
  }
}, { flush: "sync" });

watch(viewport, (element, _, onCleanup) => {
  if (!element) return;
  const measure = () => {
    treeHeight.value = element.clientHeight;
  };
  const observer = new ResizeObserver(measure);
  measure();
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});

watch(
  expandedIds,
  (ids, previous) => {
    for (const id of ids) {
      const parsed = parseWorkspaceNodeId(id);
      const root = parsed ? rootByKey.value.get(parsed.rootKey) : undefined;
      if (!parsed || !root) continue;
      const rootService = workspace.getRoot(root);
      if (!rootService.getDirResult(parsed.relativePath) &&
        (!rootService.getDirError(parsed.relativePath) || !previous?.includes(id))) {
        void rootService.loadDir(parsed.relativePath).catch(() => {});
      }
    }
  },
  { immediate: true },
);

function iconForEntry(entry: WorkspaceEntry, isExpanded: boolean): string {
  const contributed = fileIcons.getIconClass(entry.name, {
    folder: entry.type === "directory",
    expanded: isExpanded,
  });
  if (contributed) return contributed;
  if (entry.type === "directory") {
    return isExpanded ? "i-codicon-folder-opened" : "i-codicon-folder";
  }
  const ext = entry.name.split(".").at(-1)?.toLowerCase() ?? "";
  if (ext === "vue") return "i-codicon-symbol-color";
  if (ext === "json") return "i-codicon-json";
  if (ext === "md") return "i-codicon-markdown";
  if (ext === "ts" || ext === "tsx" || ext === "js" || ext === "jsx") {
    return "i-codicon-symbol-class";
  }
  return "i-codicon-file";
}

const SLOW_LOADING_DELAY_MS = 200;
const canCollapse = computed(() => expandedIds.value.length > 0);
const loadingDirIds = computed(() => {
  const ids = new Set<string>();
  for (const root of roots.value) {
    if (workspace.getRoot(root).isLoadingDir()) {
      ids.add(workspaceNodeId(root, ""));
    }
  }
  for (const id of expandedIds.value) {
    const parsed = parseWorkspaceNodeId(id);
    const root = parsed ? rootByKey.value.get(parsed.rootKey) : undefined;
    if (parsed && root && workspace.getRoot(root).isLoadingDir(parsed.relativePath)) {
      ids.add(id);
    }
  }
  return ids;
});
const treeBusy = computed(() => loadingDirIds.value.size > 0);
const slowLoadingIds = reactive(new Set<string>());
const slowLoadingTimers = new Map<string, ReturnType<typeof setTimeout>>();

watch(
  loadingDirIds,
  (active) => {
    for (const [id, timer] of slowLoadingTimers) {
      if (!active.has(id)) {
        clearTimeout(timer);
        slowLoadingTimers.delete(id);
      }
    }
    for (const id of [...slowLoadingIds]) {
      if (!active.has(id)) slowLoadingIds.delete(id);
    }
    for (const id of active) {
      if (slowLoadingIds.has(id) || slowLoadingTimers.has(id)) continue;
      slowLoadingTimers.set(
        id,
        setTimeout(() => {
          slowLoadingTimers.delete(id);
          if (loadingDirIds.value.has(id)) slowLoadingIds.add(id);
        }, SLOW_LOADING_DELAY_MS),
      );
    }
  },
  { immediate: true },
);

onScopeDispose(() => {
  for (const timer of slowLoadingTimers.values()) clearTimeout(timer);
  slowLoadingTimers.clear();
  slowLoadingIds.clear();
});

const showProgress = computed(() => slowLoadingIds.size > 0);

function encodeUriPathSegments(slashedPath: string): string {
  return slashedPath
    .split("/")
    .map((segment, index) =>
      index === 1 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment),
    )
    .join("/");
}

function formatOsFsPathUri(path: OsFsPath, defaultHarnessId?: string): string {
  const win32 = !path.path.startsWith("/");
  if (
    path.executorId === undefined &&
    (defaultHarnessId === undefined || path.harnessId === defaultHarnessId)
  ) {
    if (win32) {
      const slashed = path.path.replaceAll("\\", "/");
      if (slashed.startsWith("//")) {
        const rest = slashed.slice(2);
        const slash = rest.indexOf("/");
        const authority = slash >= 0 ? rest.slice(0, slash) : rest;
        const uncPath = slash >= 0 ? rest.slice(slash) : "/";
        return `file://${encodeURIComponent(authority)}${encodeUriPathSegments(uncPath)}`;
      }
      const drivePath = slashed.startsWith("/") ? slashed : `/${slashed}`;
      return `file://${encodeUriPathSegments(drivePath)}`;
    }
    return `file://${encodeUriPathSegments(path.path)}`;
  }
  const authority = encodeURIComponent(
    path.executorId !== undefined ? `${path.harnessId}@${path.executorId}` : path.harnessId,
  );
  const slashed = win32 ? path.path.replaceAll("\\", "/") : path.path;
  const uriPath = slashed.startsWith("/") ? slashed : `/${slashed}`;
  const params = new URLSearchParams({ harness: path.harnessId });
  if (path.executorId !== undefined) params.set("executor", path.executorId);
  return `harness-fs://${authority}${encodeUriPathSegments(uriPath)}?${params.toString()}`;
}

function buildChildren(root: OsFsPath, relativePath: string): TreeNode[] | undefined {
  const rootService = workspace.getRoot(root);
  const dir = rootService.getDirResult(relativePath);
  const edit = editing.value;
  const newNode =
    edit &&
    edit.action !== "rename" &&
    edit.target.root.equals(root) &&
    edit.target.relativePath === relativePath
      ? {
          id: edit.rowId,
          label: nameLabels[edit.action],
          icon: edit.action === "new-folder" ? "i-codicon-folder" : "i-codicon-file",
        }
      : undefined;
  if (!dir) {
    if (newNode) return [newNode];
    const error = rootService.getDirError(relativePath);
    if (error && !rootService.isLoadingDir(relativePath)) {
      return [{
        id: `error:${workspaceNodeId(root, relativePath)}`,
        label: error,
        icon: "i-codicon-warning",
        actions: [{ id: "retry", label: "Retry loading folder", icon: "i-codicon-refresh" }],
      }];
    }
    return undefined;
  }

  const children: TreeNode[] = dir.entries.map((entry) => {
    const id = workspaceNodeId(root, entry.relativePath);
    const isDir = entry.type === "directory";
    const isExpanded = isDir && expandedSet.value.has(id);
    const hasLoadedDir = isDir && rootService.getDirResult(entry.relativePath) !== undefined;
    const isDirty = !isDir && editor.isDirty(entry.path);

    const uri = formatOsFsPathUri(entry.path, gateway?.defaultHarnessId.value);
    const decoration = fileDecorations?.get({ uri }, isDir);
    return {
      id,
      label: entry.name,
      icon: iconForEntry(entry, isExpanded && hasLoadedDir),
      decoration: isDirty ? { ...decoration, badge: ["●", decoration?.badge].filter(Boolean).join(" "), color: decoration?.color ?? "var(--modified)" } : decoration,
      hasChildren: isDir || undefined,
      loading: (isDir && !hasLoadedDir && slowLoadingIds.has(id)) || undefined,
      children: isDir && (isExpanded || hasLoadedDir)
        ? buildChildren(root, entry.relativePath)
        : undefined,
    };
  });
  if (newNode) children.unshift(newNode);
  if (dir.truncated) {
    children.push({
      id: `truncated:${workspaceNodeId(root, relativePath)}`,
      label: `Showing first ${dir.entries.length} entries`,
      icon: "i-codicon-info",
    });
  }
  return children;
}

const treeNodes = computed<TreeNode[]>(() => {
  const folders = roots.value;
  const names = folders.map((root) => root.basename);
  const duplicateNames = new Set(names.filter((name, index) => names.indexOf(name) !== index));
  return folders.map((root, index) => {
    const id = workspaceNodeId(root, "");
    const label = names[index]!;
    const displayPath = root.display;
    const rootService = workspace.getRoot(root);
    const isExpanded = expandedSet.value.has(id);
    const hasLoadedRoot = rootService.getDirResult("") !== undefined;
    const error = rootService.getDirError("");
    const decoration = fileDecorations?.get(
      { uri: formatOsFsPathUri(root, gateway?.defaultHarnessId.value) },
      true,
    );
    const hasDuplicateName = duplicateNames.has(label);
    const executorLabel =
      root.executorId !== undefined ? formatExecutorLabel(root.executorId) : undefined;
    const description = executorLabel
      ? hasDuplicateName
        ? `${executorLabel} · ${displayPath}`
        : executorLabel
      : hasDuplicateName
        ? displayPath
        : undefined;
    const locationTooltip = executorLabel ? `[${executorLabel}] ${displayPath}` : displayPath;
    const tooltip = error
      ? `${locationTooltip}\n${error}`
      : hasDuplicateName && !executorLabel
        ? decoration?.tooltip
        : [locationTooltip, decoration?.tooltip].filter(Boolean).join("\n");
    return {
      id,
      label,
      description,
      decoration: error
        ? { ...decoration, tooltip, color: "var(--muted)" }
        : tooltip
          ? { ...decoration, tooltip }
          : decoration,
      icon:
        fileIcons.getIconClass(root.path, {
          folder: true,
          root: true,
          expanded: isExpanded && hasLoadedRoot,
        }) ??
        (isExpanded && hasLoadedRoot ? "i-codicon-root-folder-opened" : "i-codicon-root-folder"),
      hasChildren: true,
      loading: (!hasLoadedRoot && slowLoadingIds.has(id)) || undefined,
      children: buildChildren(root, ""),
    };
  });
});

watch([treeNodes, revealAfterEdit], async ([nodes, pending]) => {
  if (!pending || pending.activation !== activation || pending.state !== treeState.value) return;
  const contains = (nodes: readonly TreeNode[]): boolean => nodes.some(
    (node) => node.id === pending.id || (node.children && contains(node.children)),
  );
  if (!contains(nodes)) return;
  revealAfterEdit.value = undefined;
  pending.state.selectedIds = [pending.id];
  await nextTick();
  if (pending.activation === activation && pending.state === treeState.value) tree.value?.focus(pending.id);
});

function onTreeAction(action: TreeAction, node: TreeNode) {
  if (action.id !== "retry" || !node.id.startsWith("error:")) return;
  const target = parseWorkspaceNodeId(node.id.slice("error:".length));
  const root = target ? rootByKey.value.get(target.rootKey) : undefined;
  if (target && root) {
    void workspace.getRoot(root).loadDir(target.relativePath, true).catch(() => {});
  }
}

async function pickRootFolder() {
  const workspaceId = currentWorkspace.value?.id;
  const remote = workspaceId ? workspace.getRemoteInfo(workspaceId) : undefined;
  const defaultHarnessId = gateway?.defaultHarnessId.value;
  const targetHarnessId =
    remote?.harnessId ??
    (defaultHarnessId && roots.value[0] && roots.value[0].harnessId !== defaultHarnessId
      ? roots.value[0].harnessId
      : undefined);
  const rpc = targetHarnessId
    ? gateway?.scope(targetHarnessId).get(RpcClientService)
    : localRpc;
  if (targetHarnessId && !rpc) {
    notifications.error("Remote workspace is not connected.");
    return;
  }
  const executors = currentWorkspace.value?.executors ?? [];
  let targetExecutorId: FsExecutorId | undefined =
    roots.value[0]?.executorId ?? executors[0]?.executorId;
  let initialPath: string | undefined =
    roots.value[0]?.path ?? executors[0]?.folders[0]?.path;
  if (workspaceId && !remote && executors.length > 1 && quickInput) {
    const choice = await quickInput.showQuickPick(
      executors.map((exec) => ({
        id: exec.executorId ?? "__local__",
        label: exec.executorId === undefined ? "Local" : formatExecutorLabel(exec.executorId),
        description: exec.folders[0]?.display,
      })),
      {
        title: folderActionLabel.value,
        placeHolder: "Select an executor for the new folder",
      },
    );
    if (!choice || workspaceId !== currentWorkspace.value?.id) return;
    targetExecutorId = choice.id === "__local__" ? undefined : brand<FsExecutorId>(choice.id);
    const matched = executors.find((exec) => exec.executorId === targetExecutorId);
    initialPath = matched?.folders[0]?.path;
  }
  const picked = await pickerScope.get(UiFilePickerService).pickFolder({
    title: folderActionLabel.value,
    confirmLabel: currentWorkspace.value ? "Add Folder" : "Open Folder",
    initialPath,
    executorId: targetExecutorId,
    rpc,
  });
  if (!picked || workspaceId !== currentWorkspace.value?.id) return;
  if (workspaceId) workspace.addFolder(workspaceId, picked);
  else workspace.openFolder(picked);
}

function collapseAll() {
  expandedIds.value = [];
}

function refreshAll() {
  const directories = new Map(roots.value.map((root) => [root.key, new Set([""])] as const));
  for (const id of expandedIds.value) {
    const folder = parseWorkspaceNodeId(id);
    if (folder) directories.get(folder.rootKey)?.add(folder.relativePath);
  }
  for (const [rootKey, paths] of directories) {
    const root = rootByKey.value.get(rootKey);
    if (!root) continue;
    const service = workspace.getRoot(root);
    for (const relativePath of paths) {
      void service.loadDir(relativePath, true).catch(console.error);
    }
  }
}

function parentPath(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

function getTarget(id?: string): FileTarget | undefined {
  const parsed = id ? parseWorkspaceNodeId(id) : undefined;
  const root = parsed ? rootByKey.value.get(parsed.rootKey) : undefined;
  if (!parsed || !root) return;
  if (!parsed.relativePath) return { root, path: root, relativePath: "", isDirectory: true };
  const dir = workspace.getRoot(root).getDirResult(parentPath(parsed.relativePath));
  const entry = dir?.entries.find((item) => item.relativePath === parsed.relativePath);
  if (entry) {
    return {
      root,
      path: entry.path,
      relativePath: parsed.relativePath,
      isDirectory: entry.type === "directory",
    };
  }
}

function isTargetPresent(target: FileTarget): boolean {
  const { root, relativePath, isDirectory } = target;
  if (getTarget(workspaceNodeId(root, relativePath))?.isDirectory !== isDirectory) return false;
  for (let ancestor = parentPath(relativePath); ancestor; ancestor = parentPath(ancestor)) {
    if (!getTarget(workspaceNodeId(root, ancestor))?.isDirectory) return false;
  }
  return true;
}

watchEffect(() => {
  const pending = pendingDelete.value;
  if (pending && (pending.contextId !== treeContextId.value || !isTargetPresent(pending.target))) {
    pending.controller.abort();
  }
});

function createFromToolbar(action: CreateAction) {
  const root = roots.value[0];
  if (!root) return;
  const target = getTarget(focusedId.value) ?? getTarget(selectedIds.value[0]);
  const parent: FileTarget = target
    ? target.isDirectory
      ? target
      : {
          root: target.root,
          path: parentPath(target.relativePath)
            ? target.root.join(parentPath(target.relativePath))
            : target.root,
          relativePath: parentPath(target.relativePath),
          isDirectory: true,
        }
    : { root, path: root, relativePath: "", isDirectory: true };
  void startEdit(action, parent);
}

async function startEdit(action: NameAction, target: FileTarget) {
  if (submitting.value && submitting.value === editing.value) return;
  revealAfterEdit.value = undefined;
  const id = workspaceNodeId(target.root, target.relativePath);
  const edit = { action, target, rowId: action === "rename" ? id : `new:${id}` };
  draftName.value = action === "rename" ? target.relativePath.split("/").at(-1)! : "";
  nameError.value = "";
  editing.value = edit;
  if (action !== "rename") {
    const ancestors = [workspaceNodeId(target.root)];
    const segments = target.relativePath.split("/").filter(Boolean);
    segments.forEach((_, index) => {
      ancestors.push(workspaceNodeId(target.root, segments.slice(0, index + 1).join("/")));
    });
    expandedIds.value = [...new Set([...expandedIds.value, ...ancestors])];
  }
  await nextTick();
  if (editing.value !== edit) return;
  tree.value?.reveal(edit.rowId);
  await nextTick();
  if (editing.value !== edit) return;
  const input = viewport.value?.querySelector<HTMLInputElement>(".files-name-input");
  input?.focus();
  const dot = draftName.value.lastIndexOf(".");
  if (action === "rename" && !target.isDirectory && dot > 0) input?.setSelectionRange(0, dot);
  else input?.select();
}

function cancelEdit(restoreFocus: boolean) {
  const edit = editing.value;
  if (!edit) return;
  editing.value = undefined;
  if (restoreFocus) tree.value?.focus(workspaceNodeId(edit.target.root, edit.target.relativePath));
}

async function confirmEdit(restoreFocus: boolean) {
  const edit = editing.value;
  if (!edit || submitting.value === edit) return;
  const { action, target } = edit;
  const { root, relativePath } = target;
  const name = draftName.value.trim();
  if (action === "rename" && name === relativePath.split("/").at(-1)) {
    cancelEdit(restoreFocus);
    return;
  }
  const pathParts = name.split(/[\\/]/);
  if (
    !name ||
    (action === "rename" && /[\\/]/.test(name)) ||
    pathParts.some((part) => !part.trim() || part === "." || part === "..")
  ) {
    if (restoreFocus) nameError.value = name ? "Enter a valid name." : "Enter a name.";
    else cancelEdit(false);
    return;
  }

  const normalizedName = !root.path.startsWith("/") ? pathParts.join("/") : name;
  const folder = action === "rename" ? parentPath(relativePath) : relativePath;
  const destination = folder ? `${folder}/${normalizedName}` : normalizedName;
  const destinationPath = root.join(destination);
  const rootService = workspace.getRoot(root);
  if (
    rootService
      .getDirResult(parentPath(destination))
      ?.entries.some((entry) => entry.relativePath === destination)
  ) {
    if (restoreFocus) nameError.value = "An item with that name already exists.";
    else cancelEdit(false);
    return;
  }

  const state = treeState.value;
  const completeOperation = workspace.captureFileOperation();
  const owner = activation;
  const isCurrent = () => owner === activation && treeState.value === state && hasRoot(root);
  submitting.value = edit;
  try {
    if (action === "new-file") {
      await fs.write(destinationPath, new Uint8Array(), { create: true, overwrite: false });
      completeOperation({ type: "create", path: destinationPath });
      if (isCurrent()) {
        await openFileEditorTab(tabs, editor, { path: destinationPath, preview: false });
      }
    } else if (action === "new-folder") {
      await fs.mkdir(destinationPath);
      completeOperation({ type: "create", path: destinationPath });
    } else {
      await editor.renamePath(target.path, destinationPath);
      completeOperation({ type: "rename", oldPath: target.path, path: destinationPath });
      const renamedId = workspaceNodeId(root, destination);
      state.selectedIds = state.selectedIds.map((id) => (id === edit.rowId ? renamedId : id));
      const oldParent = parentPath(relativePath);
      const newParent = parentPath(destination);
      rootService.refreshDir(oldParent);
      if (newParent !== oldParent) rootService.refreshDir(newParent);
    }
    if (action !== "rename") {
      const parts = destination.split("/");
      const parents = parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
      for (const parent of ["", ...parents]) await rootService.loadDir(parent, true);
      if (isCurrent()) {
        state.expandedIds = [...new Set([...state.expandedIds, ...parents.map((p) => workspaceNodeId(root, p))])];
      }
    }
    const stillEditing = editing.value === edit;
    if (editing.value === edit) cancelEdit(false);
    if (stillEditing && restoreFocus && isCurrent()) {
      revealAfterEdit.value = { id: workspaceNodeId(root, destination), state, activation: owner };
    }
  } catch (error) {
    if (!isCurrent()) return;
    const message = error instanceof Error ? error.message : "File operation failed.";
    if (editing.value === edit) {
      nameError.value = message;
      if (restoreFocus) {
        await nextTick();
        if (isCurrent() && editing.value === edit) viewport.value?.querySelector<HTMLInputElement>(".files-name-input")?.focus();
      }
    } else notifications.error(message);
  } finally {
    if (submitting.value === edit) submitting.value = undefined;
  }
}

async function openMenu(
  node: TreeNode | undefined,
  event: MouseEvent | KeyboardEvent,
  anchor?: ContextMenuAnchor,
) {
  const target = getTarget(node?.id);
  if (node && !target) return;
  menu.value = { context: { target, treeContextId: treeContextId.value }, label: node?.label ?? "Files" };
  if (!menuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  const focusTarget = viewport.value?.querySelector<HTMLElement>('[role="tree"]');
  const menuAnchor = event instanceof MouseEvent ? event : anchor instanceof HTMLElement ? anchor : focusTarget;
  if (!menuAnchor) return;
  await nextTick();
  contextMenu.value?.show(menuAnchor, focusTarget ?? undefined);
}

const menuGroups = computed(() => {
  const context = menu.value?.context;
  if (!context || context.treeContextId !== treeContextId.value) return [];
  const target = context.target;
  if (target && !getTarget(workspaceNodeId(target.root, target.relativePath))) return [];
  return explorer.fileMenu.resolve({
    ...context,
    rootCount: roots.value.length,
    canCollapse: canCollapse.value,
    folderActionLabel: folderActionLabel.value,
    isMac,
    open: async () => { if (target) await openFileEditorTab(tabs, editor, { path: target.path, preview: false }); },
    create: (action) => { if (target) void startEdit(action, target); else createFromToolbar(action); },
    copyPath: async (relative) => { if (target) await copyPath(target, relative); },
    rename: async () => { if (target) await startEdit("rename", target); },
    delete: async () => { if (target) await deleteTarget(target); },
    pickRoot: pickRootFolder,
    removeRoot: () => { if (target) removeRoot(target.root); },
    refresh: refreshAll,
    collapseAll,
  });
});

async function copyPath(target: FileTarget, relative: boolean) {
  const { root, path, relativePath } = target;
  let text = path.display;
  if (relative) {
    const rootName = root.basename;
    text =
      roots.value.length > 1
        ? [rootName, relativePath].filter(Boolean).join("/")
        : relativePath || ".";
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    notifications.error("Could not copy the path.");
  }
}

function removeRoot(root: OsFsPath) {
  if (currentWorkspace.value) workspace.removeFolder(currentWorkspace.value.id, root);
  else workspace.removeRoot(root);
}

async function deleteTarget(target: FileTarget) {
  if (pendingDelete.value || !isTargetPresent(target)) return;
  const pending = { target, contextId: treeContextId.value, controller: new AbortController() };
  pendingDelete.value = pending;
  const answer = await notifications.showMessage({
    message: `Permanently delete “${target.relativePath}”?`,
    severity: "warning",
    modal: true,
    actions: ["Delete"],
  }, pending.controller.signal);
  if (pendingDelete.value === pending) pendingDelete.value = undefined;
  await nextTick();
  if (pending.contextId !== treeContextId.value) return;
  if (document.activeElement === document.body) tree.value?.focus();
  if (answer !== 0 || pending.controller.signal.aborted || !isTargetPresent(target)) return;
  const completeOperation = workspace.captureFileOperation();
  try {
    if (await fs.delete(target.path, { recursive: true })) {
      workspace.getRoot(target.root).refreshDir(parentPath(target.relativePath));
      completeOperation({ type: "delete", path: target.path });
    }
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Could not delete the item.");
  }
}

function onTreeKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "tree")
    return;
  const target = getTarget(focusedId.value);
  if (!target?.relativePath) return;
  const unmodified = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  const rename = unmodified && (event.key === "F2" || (isMac && event.key === "Enter"));
  const remove = !event.ctrlKey && !event.altKey && (
    (event.key === "Delete" && !event.metaKey) ||
    (isMac && event.metaKey && event.key === "Backspace")
  );
  if (!rename && !remove) return;
  event.stopPropagation();
  event.preventDefault();
  if (rename) void startEdit("rename", target);
  else void deleteTarget(target);
}

function onNameKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") {
    event.preventDefault();
    void confirmEdit(true);
  } else if (event.key === "Escape") {
    event.preventDefault();
    cancelEdit(true);
  }
}
function onBackgroundKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
  if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable]")) return;
  void openMenu(undefined, event);
}
</script>

<template>
  <section class="panel-fill files-panel" @keydown="onBackgroundKeydown" @contextmenu="openMenu(undefined, $event)">
    <div v-if="treeNodes.length === 0 && !workspace.synced.value" class="files-skeleton" aria-hidden="true">
      <div v-for="w in [58, 74, 46, 68, 52]" :key="w" class="files-skeleton-row">
        <span class="files-skeleton-bar" :style="{ width: `${w}%` }" />
      </div>
    </div>

    <div v-else-if="treeNodes.length === 0" class="files-empty">
      <p>{{ currentWorkspace ? "No folders yet." : "Open a workspace to browse files." }}</p>
      <Button v-if="currentWorkspace" variant="primary" @click="pickRootFolder">Add Folder</Button>
    </div>

    <template v-else>
      <div class="files-toolbar">
        <span class="files-toolbar-title" :title="currentWorkspace?.name">{{
          currentWorkspace?.name ?? "Folders"
        }}</span>
        <div class="files-toolbar-actions" role="toolbar" aria-label="File actions">
          <IconButton
            icon="i-codicon-new-file"
            label="New File"
            @click="createFromToolbar('new-file')"
          />
          <IconButton
            icon="i-codicon-new-folder"
            label="New Folder"
            @click="createFromToolbar('new-folder')"
          />
          <IconButton icon="i-codicon-refresh" label="Refresh Explorer" @click="refreshAll" />
          <IconButton
            icon="i-codicon-collapse-all"
            label="Collapse Folders"
            :disabled="!canCollapse"
            @click="collapseAll"
          />
        </div>
      </div>

      <div ref="viewport" class="files-viewport" @keydown.capture="onTreeKeydown">
        <div v-if="showProgress" class="files-progress" role="progressbar" aria-label="Loading files">
          <div class="files-progress-bit" />
        </div>
        <Tree
          :key="treeContextId"
          ref="tree"
          v-model:expanded-ids="expandedIds"
          v-model:selected-ids="selectedIds"
          :nodes="treeNodes"
          :multiple="false"
          :height="treeHeight"
          :aria-busy="treeBusy"
          expand-on-label
          aria-label="Explorer"
          @contextmenu="openMenu"
          @focus-change="focusedId = $event"
          @action="onTreeAction"
        >
          <template #label="{ node }">
            <input
              v-if="editing && editing.rowId === node.id"
              v-model="draftName"
              class="files-name-input"
              :aria-label="nameLabels[editing.action]"
              :aria-invalid="nameError ? 'true' : undefined"
              :aria-describedby="nameError ? nameErrorId : undefined"
              :readonly="submitting === editing"
              :aria-busy="submitting === editing"
              autocomplete="off"
              spellcheck="false"
              @mousedown.stop
              @click.stop
              @contextmenu.stop
              @keydown.stop="onNameKeydown"
              @blur="confirmEdit(false)"
              @input="nameError = ''"
            />
            <span v-else class="vc-tree-label">{{ node.label }}</span>
          </template>
        </Tree>
      </div>
      <Notice v-if="editing && nameError" :id="nameErrorId" severity="error" class="files-name-error">{{
        nameError
      }}</Notice>
    </template>

    <ContextMenu ref="contextMenu" v-model:open="menuOpen" :groups="menuGroups"
      :label="`Actions for ${menu?.label ?? 'Files'}`"
      :on-error="(error) => notifications.error(error instanceof Error ? error.message : 'File action failed.')" />
  </section>
</template>

<style scoped>
.files-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--surface);
}

.files-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  gap: 8px;
  padding: 1px 12px 1px 10px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  border-bottom: 1px solid var(--border);
}

.files-toolbar-actions {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
}

.files-toolbar-actions :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
}

.files-toolbar-actions :deep(.icon-button > span) {
  width: 16px;
  height: 16px;
}

.files-toolbar-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.files-toolbar-actions :disabled {
  background: transparent;
  color: var(--muted);
  cursor: default;
  opacity: 0.45;
}

.files-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
}

.files-progress {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
  z-index: 15;
}

.files-progress-bit {
  position: absolute;
  top: 0;
  left: 0;
  width: 2%;
  height: 2px;
  background: var(--accent);
  animation: files-progress-slide 4s linear infinite;
  transform: translate3d(0, 0, 0);
}

@media (prefers-reduced-motion: reduce) {
  .files-progress-bit {
    width: 100%;
    opacity: 0.45;
    animation: none;
  }
}

@keyframes files-progress-slide {
  from {
    transform: translateX(0%) scaleX(1);
  }
  50% {
    transform: translateX(2500%) scaleX(3);
  }
  to {
    transform: translateX(4900%) scaleX(1);
  }
}

.files-viewport :deep(.vc-tree-description) {
  max-width: 60%;
  overflow: hidden;
  text-overflow: ellipsis;
  direction: rtl;
}

.files-name-input {
  flex: 1;
  min-width: 0;
  height: 20px;
  padding: 0 3px;
  border: 1px solid var(--selection-border);
  border-radius: 2px;
  background: var(--input);
  color: var(--fg);
  font: inherit;
  outline: none;
}

.files-name-input[aria-invalid="true"] {
  border-color: var(--red);
}

.files-name-error {
  padding: 4px 10px;
}



.files-empty {
  padding: 20px;
  font-size: 12px;
  color: var(--muted);
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
}
.files-empty p {
  margin: 0;
}

.files-skeleton {
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.files-skeleton-row {
  height: 14px;
  display: flex;
  align-items: center;
}

.files-skeleton-bar {
  height: 10px;
  border-radius: 3px;
  background: var(--hover);
}
</style>

import { brand } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { SecondarySidebarService } from "@harness/ui-secondary-sidebar";
import {
  computed,
  effectScope,
  onScopeDispose,
  reactive,
  ref,
  shallowReactive,
  toRef,
  watch,
  type ComputedRef,
  type EffectScope,
  type Ref,
} from "vue";
import { z } from "zod";
import { WorkspaceSchema, WorkspaceStateSyncContract } from "@harness/workspace-fs/contract";
import { parseWorkspaceNodeId, workspaceNodeId } from "@harness/workspace-fs/node-id";
export { parseWorkspaceNodeId, workspaceNodeId };
import {
  WorkspaceRpcContract,
  WorkspaceStreamContract,
  workspaceRootsField,
  type ReadDirResult,
  type ReadFileResult,
  type WorkspaceEntry,
  type WorkspaceWatchEvent,
} from "@harness/workspace-fs/rpc";
import type { Workspace, WorkspaceId } from "@harness/workspace-catalog/types";
import { createWorkspaceFolderMenu, createFileMenu } from "./menus.ts";

function parentDirectory(folder: string): string {
  const trimmed = folder.trim().replace(/[\\/]+$/, "");
  const sepIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (sepIndex < 0) return "";
  if (sepIndex === 0) return trimmed.slice(0, 1);
  if (sepIndex === 2 && /^[A-Za-z]:/.test(trimmed)) return trimmed.slice(0, 3);
  return trimmed.slice(0, sepIndex);
}

export { WorkspaceSchema, WorkspaceStateSyncContract };
export {
  WorkspaceRpcContract,
  WorkspaceStreamContract,
  type ReadDirResult,
  type ReadFileResult,
  type Workspace,
  type WorkspaceEntry,
  type WorkspaceWatchEvent,
};

export type { FileMenuTarget, FileMenuContext, WorkspaceFolderMenuContext } from "./menus.ts";

import { WorkspaceRootService, type FileChangeListener, type FileTreeState } from "@harness/workspace-fs/ui";
export { WorkspaceRootService, type FileChangeListener, type FileTreeState };

interface RemoteWorkspaceEntry {
  readonly harnessId: string;
  name: string;
  readonly scope: Scope;
  readonly sync: {
    readonly items: {
      readonly items: Workspace[];
      readonly synced: boolean;
    };
  };
  readonly effect: EffectScope;
}

export class UiWorkspaceService {
  readonly folderMenu = createWorkspaceFolderMenu();
  readonly shortcuts = optionalInject(UiKeybindingsService)?.use(
    "files",
    {
      rename: { label: "Rename", key: "F2", mac: "Enter" },
      delete: { label: "Delete", key: "Delete", mac: "mod+Backspace" },
    },
    { category: "Explorer" },
  );
  readonly fileMenu = createFileMenu(this.shortcuts);
  readonly browseRoot: Ref<string> = ref("");
  readonly activeWorkspaceId: Ref<WorkspaceId>;
  readonly workspaces: ComputedRef<readonly Workspace[]>;
  readonly synced: ComputedRef<boolean>;
  readonly currentWorkspace: ComputedRef<Workspace | undefined>;

  private readonly currentScope = inject(CurrentScope);
  private readonly gateway = optionalInject(UiGatewayService);
  private readonly storage = inject(UiStorageService);
  private readonly sessions = inject(UiSessionsService);
  private readonly rpc = inject(RpcClientService).use(WorkspaceRpcContract);
  private readonly workspaceSync = inject(StateSyncClientService).use(WorkspaceStateSyncContract);
  private readonly remoteSyncs = shallowReactive(new Map<string, RemoteWorkspaceEntry>());
  private readonly local = this.storage.use("core:ui-workspace:local", {
    activeWorkspaceId: brandedSchema<WorkspaceId>(z.string()).default(brand<WorkspaceId>("default")),
    lastPickerParent: z.string().default(""),
  });

  private readonly rootScopes = new Map<
    string,
    { readonly scope: Scope; readonly service: WorkspaceRootService }
  >();
  private readonly workspaceScopes = new Map<WorkspaceId, Scope>();
  private readonly treeStates = reactive(new Map<string, FileTreeState>());
  private readonly treeRoots = new Map<string, Set<string>>();
  private readonly changeListeners = new Set<FileChangeListener>();

  readonly activeRoots: ComputedRef<string[]> = computed(() => {
    const current = this.sessions.current.value;
    if (current) {
      const raw = current.digest.get(workspaceRootsField);
      if (raw) {
        return raw.filter((item) => item.length > 0);
      }
      const ws = this.getWorkspace(current.workspaceId) ?? this.currentWorkspace.value;
      if (ws) return [...ws.folders];
    }
    const workspace = this.currentWorkspace.value;
    return workspace ? [...workspace.folders] : [];
  });

  constructor() {
    this.activeWorkspaceId = toRef(this.local, "activeWorkspaceId");
    this.workspaces = computed(() => {
      const merged = [...this.workspaceSync.items.items];
      for (const remote of this.remoteSyncs.values()) {
        merged.push(...remote.sync.items.items);
      }
      return merged;
    });
    this.synced = computed(() => this.workspaceSync.items.synced);
    this.currentWorkspace = computed(
      () =>
        this.workspaces.value.find((item) => item.id === this.activeWorkspaceId.value) ??
        this.workspaces.value[0],
    );

    if (this.gateway) {
      watch(
        () => this.gateway.harnesses.value,
        (harnesses) => {
          const defaultId = this.gateway?.defaultHarnessId.value;
          const activeIds = new Set<string>();
          for (const harness of harnesses) {
            if (harness.harnessId === defaultId || harness.status !== "connected") continue;
            activeIds.add(harness.harnessId);
            const existing = this.remoteSyncs.get(harness.harnessId);
            if (existing) {
              if (existing.name !== harness.name) {
                this.remoteSyncs.set(harness.harnessId, { ...existing, name: harness.name });
              }
              continue;
            }
            const scope = this.gateway!.scope(harness.harnessId);
            const effect = effectScope(true);
            const sync = effect.run(() =>
              scope.get(StateSyncClientService).use(WorkspaceStateSyncContract),
            )!;
            this.remoteSyncs.set(harness.harnessId, {
              harnessId: harness.harnessId,
              name: harness.name,
              scope,
              sync,
              effect,
            });
          }
          for (const [id, remote] of this.remoteSyncs) {
            if (activeIds.has(id)) continue;
            this.remoteSyncs.delete(id);
            remote.effect.stop();
          }
        },
        { immediate: true },
      );
    }

    void this.initBrowseRoot();

    watch(
      () => this.activeRoots.value,
      (roots) => {
        for (const root of roots) {
          const service = this.getRoot(root);
          if (!service.getDirResult("") && !service.getDirError("")) {
            void service.loadDir("").catch(() => {});
          }
        }
      },
      { immediate: true, deep: true },
    );

    onScopeDispose(() => {
      for (const entry of this.rootScopes.values()) {
        entry.scope.dispose();
      }
      this.rootScopes.clear();
      for (const remote of this.remoteSyncs.values()) {
        remote.effect.stop();
      }
      this.remoteSyncs.clear();
    });
  }

  private async initBrowseRoot(): Promise<void> {
    try {
      const { root } = await this.rpc.browseRoot({});
      this.browseRoot.value = root;
    } catch {}
  }

  getRemoteInfo(workspaceId: WorkspaceId): { readonly harnessId: string; readonly name: string } | undefined {
    for (const remote of this.remoteSyncs.values()) {
      if (remote.sync.items.items.some((item) => item.id === workspaceId)) {
        return { harnessId: remote.harnessId, name: remote.name };
      }
    }
    return undefined;
  }

  private getRemoteForRoot(root: string) {
    const active = this.currentWorkspace.value;
    if (active?.folders.includes(root)) {
      const info = this.getRemoteInfo(active.id);
      if (info) return this.remoteSyncs.get(info.harnessId);
    }
    for (const remote of this.remoteSyncs.values()) {
      if (remote.sync.items.items.some((item) => item.folders.includes(root))) {
        return remote;
      }
    }
    return undefined;
  }

  private getSyncForWorkspace(id: WorkspaceId) {
    for (const remote of this.remoteSyncs.values()) {
      if (remote.sync.items.items.some((item) => item.id === id)) {
        return remote.sync;
      }
    }
    return this.workspaceSync;
  }

  getRoot(root: string): WorkspaceRootService {
    const remote = this.getRemoteForRoot(root);
    const cacheKey = `${remote?.harnessId ?? "local"}:${root}`;
    const existing = this.rootScopes.get(cacheKey);
    if (existing) return existing.service;

    const parentScope = remote?.scope ?? this.currentScope;
    const scope = parentScope.createChild({ id: `workspace-root:${cacheKey}` });
    scope.provide(WorkspaceRootService, createDescriptor(WorkspaceRootService, root));
    const service = scope.get(WorkspaceRootService);
    service.onFileChange((event, sourceRoot) => {
      for (const listener of this.changeListeners) {
        listener(event, sourceRoot);
      }
    });
    this.rootScopes.set(cacheKey, { scope, service });
    return service;
  }

  onFileChange(listener: FileChangeListener): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  getFileTreeState(contextId: string, roots: readonly string[]): FileTreeState {
    let state = this.treeStates.get(contextId);
    if (!state) {
      state = reactive({
        expandedIds: roots.map((root) => workspaceNodeId(root, "")),
        selectedIds: [],
      });
      this.treeStates.set(contextId, state);
      this.treeRoots.set(contextId, new Set(roots));
    } else {
      const knownRoots = this.treeRoots.get(contextId)!;
      const addedRoots = roots.filter((root) => !knownRoots.has(root));
      if (addedRoots.length) {
        for (const root of addedRoots) knownRoots.add(root);
        state.expandedIds = [...new Set([...state.expandedIds, ...addedRoots.map((root) => workspaceNodeId(root))])];
      }
    }
    return state;
  }

  addRoot(root: string): void {
    const current = this.sessions.current.value;
    const trimmed = root.trim();
    if (!trimmed) return;
    if (!current) {
      const workspace = this.currentWorkspace.value;
      if (workspace) this.addFolder(workspace.id, trimmed);
      else this.openFolder(trimmed);
      return;
    }
    if (
      !current.digest.get(workspaceRootsField) &&
      this.getWorkspace(current.workspaceId)
    ) {
      this.addFolder(current.workspaceId, trimmed);
      return;
    }
    const next = [...this.activeRoots.value];
    if (next.includes(trimmed)) return;
    next.push(trimmed);
    void this.rpc.setSessionRoots({ sessionId: current.id, roots: next }).catch(console.error);
  }

  removeRoot(root: string): void {
    const current = this.sessions.current.value;
    if (!current) {
      const workspace = this.currentWorkspace.value;
      if (workspace) this.removeFolder(workspace.id, root);
      return;
    }
    if (
      !current.digest.get(workspaceRootsField) &&
      this.getWorkspace(current.workspaceId)
    ) {
      this.removeFolder(current.workspaceId, root);
      return;
    }
    const next = this.activeRoots.value.filter((item) => item !== root);
    if (next.length === 0) return;
    void this.rpc.setSessionRoots({ sessionId: current.id, roots: next }).catch(console.error);
  }

  reorderRoots(roots: string[]): void {
    const current = this.sessions.current.value;
    if (!current) return;
    void this.rpc.setSessionRoots({ sessionId: current.id, roots: [...roots] }).catch(console.error);
  }

  defaultPickerPath(): string {
    if (this.local.lastPickerParent) return this.local.lastPickerParent;
    const folder = this.currentWorkspace.value?.folders[0];
    return (folder && parentDirectory(folder)) || "~";
  }

  rememberPickedFolder(folder: string): void {
    const parent = parentDirectory(folder);
    if (parent) this.local.lastPickerParent = parent;
  }

  getWorkspace(id: WorkspaceId): Workspace | undefined {
    return this.workspaces.value.find((item) => item.id === id);
  }

  createWorkspace(options: {
    readonly name?: string;
    readonly folders: readonly string[];
    readonly instructions?: string;
    readonly defaultPresetId?: string;
  }): Workspace {
    const folders = options.folders
      .map((folder) => folder.trim())
      .filter((folder) => folder.length > 0);
    if (folders.length === 0) {
      throw new Error("A workspace requires at least one folder");
    }
    const workspace: Workspace = {
      id: brand<WorkspaceId>(crypto.randomUUID()),
      name: options.name?.trim() || "New workspace",
      folders,
      instructions: options.instructions ?? "",
      defaultPresetId: options.defaultPresetId || undefined,
    };
    this.workspaceSync.items.items.push(workspace);
    this.local.activeWorkspaceId = workspace.id;
    this.rememberPickedFolder(folders[0]!);
    return workspace;
  }

  async createRemoteWorkspace(
    harnessId: string,
    options: {
      readonly name?: string;
      readonly folders: readonly string[];
      readonly instructions?: string;
      readonly defaultPresetId?: string;
    },
  ): Promise<Workspace> {
    const folders = options.folders
      .map((folder) => folder.trim())
      .filter((folder) => folder.length > 0);
    if (folders.length === 0) {
      throw new Error("A workspace requires at least one folder");
    }
    const remote = this.remoteSyncs.get(harnessId);
    if (!remote) {
      throw new Error(`Remote harness '${harnessId}' is not connected`);
    }
    if (!remote.sync.items.synced) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          stop();
          reject(new Error("Timed out waiting for remote workspace sync"));
        }, 10_000);
        const stop = watch(
          () => remote.sync.items.synced,
          (synced) => {
            if (!synced) return;
            clearTimeout(timer);
            stop();
            resolve();
          },
          { immediate: true },
        );
      });
    }
    const existing = remote.sync.items.items.find(
      (ws) =>
        ws.folders.length === folders.length &&
        folders.every((folder, index) => ws.folders[index] === folder),
    );
    if (existing) {
      this.local.activeWorkspaceId = existing.id;
      return existing;
    }
    const workspace: Workspace = {
      id: brand<WorkspaceId>(`remote-${crypto.randomUUID()}`),
      name: options.name?.trim() || "Remote workspace",
      folders,
      instructions: options.instructions ?? "",
      defaultPresetId: options.defaultPresetId || undefined,
    };
    remote.sync.items.items.push(workspace);
    this.local.activeWorkspaceId = workspace.id;
    return workspace;
  }

  openFolder(folder: string): Workspace {
    const trimmed = folder.trim();
    if (!trimmed) throw new Error("A folder is required");
    const existing = this.workspaces.value.find((item) => item.folders.includes(trimmed));
    if (existing) {
      this.local.activeWorkspaceId = existing.id;
      this.rememberPickedFolder(trimmed);
      return existing;
    }
    const name =
      trimmed
        .split(/[\\/]/)
        .filter((part) => part.length > 0)
        .at(-1) ?? trimmed;
    return this.createWorkspace({ name, folders: [trimmed] });
  }

  duplicateWorkspace(sourceId: WorkspaceId): Workspace | undefined {
    const source = this.getWorkspace(sourceId);
    if (!source) return undefined;
    if (this.getRemoteInfo(sourceId)) {
      const copy = {
        ...source,
        id: brand<WorkspaceId>(`remote-${crypto.randomUUID()}`),
        name: `${source.name} (Copy)`,
        folders: [...source.folders],
      };
      this.getSyncForWorkspace(sourceId).items.items.push(copy);
      this.local.activeWorkspaceId = copy.id;
      return copy;
    }
    return this.createWorkspace({
      name: `${source.name} (Copy)`,
      folders: [...source.folders],
      instructions: source.instructions,
      defaultPresetId: source.defaultPresetId,
    });
  }

  renameWorkspace(id: WorkspaceId, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const list = this.getSyncForWorkspace(id).items.items;
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return;
    list[index] = { ...list[index]!, name: trimmed };
  }

  addFolder(id: WorkspaceId, folder: string): boolean {
    const trimmed = folder.trim();
    if (!trimmed) return false;
    const list = this.getSyncForWorkspace(id).items.items;
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return false;
    const current = list[index]!;
    if (current.folders.includes(trimmed)) return false;
    list[index] = {
      ...current,
      folders: [...current.folders, trimmed],
    };
    return true;
  }

  removeFolder(id: WorkspaceId, folder: string): void {
    const list = this.getSyncForWorkspace(id).items.items;
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return;
    const current = list[index]!;
    const folders = current.folders.filter((item) => item !== folder);
    if (folders.length === 0) return;
    list[index] = { ...current, folders };
  }

  updateFolder(id: WorkspaceId, index: number, folder: string): boolean {
    const trimmed = folder.trim();
    if (!trimmed) return false;
    const list = this.getSyncForWorkspace(id).items.items;
    const wsIndex = list.findIndex((item) => item.id === id);
    if (wsIndex === -1) return false;
    const current = list[wsIndex]!;
    if (index < 0 || index >= current.folders.length) return false;
    if (current.folders[index] === trimmed) return true;
    if (current.folders.some((item, idx) => idx !== index && item === trimmed)) return false;
    const nextFolders = [...current.folders];
    nextFolders[index] = trimmed;
    list[wsIndex] = {
      ...current,
      folders: nextFolders,
    };
    return true;
  }

  updateInstructions(id: WorkspaceId, instructions: string): void {
    const list = this.getSyncForWorkspace(id).items.items;
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return;
    list[index] = {
      ...list[index]!,
      instructions,
    };
  }

  updateDefaultPreset(id: WorkspaceId, presetId: string | undefined): void {
    const list = this.getSyncForWorkspace(id).items.items;
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return;
    list[index] = { ...list[index]!, defaultPresetId: presetId || undefined };
  }

  scope(workspaceId = this.activeWorkspaceId.value): Scope {
    const id = workspaceId || brand<WorkspaceId>("default");
    let child = this.workspaceScopes.get(id);
    if (!child) {
      child = this.currentScope.createChild({ id: `workspace:${id}` });
      child.provide(SecondarySidebarService, createDescriptor(SecondarySidebarService, id));
      this.workspaceScopes.set(id, child);
    }
    return child;
  }

  secondarySidebar(workspaceId = this.activeWorkspaceId.value): SecondarySidebarService {
    return this.scope(workspaceId).get(SecondarySidebarService);
  }

  removeWorkspace(id: WorkspaceId): void {
    const list = this.getSyncForWorkspace(id).items.items;
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return;
    list.splice(index, 1);
    const child = this.workspaceScopes.get(id);
    if (child) {
      this.workspaceScopes.delete(id);
      child.dispose();
    }
    if (this.local.activeWorkspaceId === id) {
      this.local.activeWorkspaceId = list[0]?.id ?? brand<WorkspaceId>("default");
    }
  }
}

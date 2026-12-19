import { brand } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import {
  CurrentScope,
  createDescriptor,
  inject,
  onServiceInit,
  optionalInject,
  type Scope,
} from "@harness/di";
import { OsFsPath, type FsExecutorId } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import { HookSlot } from "@harness/hooks";
import { RpcClientService, type RpcClient } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { UiStorageService } from "@harness/ui-storage";
import {
  workspaceFolders,
  type Workspace,
  type WorkspaceExecutor,
  type WorkspaceId,
} from "@harness/workspace-catalog/types";
import { WorkspaceSchema, WorkspaceStateSyncContract } from "@harness/workspace-fs/contract";
import { parseWorkspaceNodeId, workspaceNodeId } from "@harness/workspace-fs/node-id";
import {
  WorkspaceBrowseRpcContract,
  workspaceRootsField,
  type ReadDirResult,
  type SearchFilesItem,
  type SearchFilesResult,
  type WorkspaceEntry,
  type WorkspaceWatchEvent,
} from "@harness/workspace-fs/rpc";
import {
  WorkspaceRootService,
  type FileChangeListener,
  type FileTreeState,
} from "@harness/workspace-fs/ui";
import { effectScope, onScopeDispose, type EffectScope } from "reactivity";
import {
  computed,
  markRaw,
  shallowReactive,
  toRef,
  watch,
  type ComputedRef,
  type Ref,
} from "vue";
import { z } from "zod";

export { parseWorkspaceNodeId, workspaceNodeId };
export { WorkspaceSchema, WorkspaceStateSyncContract };
export {
  WorkspaceBrowseRpcContract,
  workspaceFolders,
  workspaceRootsField,
  type ReadDirResult,
  type SearchFilesItem,
  type SearchFilesResult,
  type Workspace,
  type WorkspaceEntry,
  type WorkspaceExecutor,
  type WorkspaceWatchEvent,
};
export { WorkspaceSettingsSlot } from "./slots.ts";
export { WorkspaceRootService, type FileChangeListener, type FileTreeState };

export interface WorkspaceActiveContext {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly roots?: readonly OsFsPath[];
}

/** Extensible interface: override active context for workspace roots and file operations. */
export interface WorkspaceHooks {
  readonly activeContext: HookSlot<void, WorkspaceActiveContext | undefined>;
}

function groupFoldersByExecutor(folders: readonly OsFsPath[]): WorkspaceExecutor[] {
  const groups: WorkspaceExecutor[] = [];
  const byExecutor = new Map<FsExecutorId | undefined, OsFsPath[]>();
  for (const raw of folders) {
    const folder = markRaw(raw);
    let list = byExecutor.get(folder.executorId);
    if (!list) {
      list = [];
      byExecutor.set(folder.executorId, list);
      groups.push({
        ...(folder.executorId !== undefined ? { executorId: folder.executorId } : {}),
        folders: list,
      });
    }
    list.push(folder);
  }
  return groups;
}

function normalizeExecutors(options: {
  readonly folders?: readonly OsFsPath[];
  readonly executors?: readonly WorkspaceExecutor[];
}): WorkspaceExecutor[] {
  if (options.executors !== undefined) {
    const seen = new Set<FsExecutorId | undefined>();
    const result: WorkspaceExecutor[] = [];
    for (const exec of options.executors) {
      if (seen.has(exec.executorId)) {
        throw new Error(`Duplicate executor '${exec.executorId ?? "local"}' in workspace`);
      }
      seen.add(exec.executorId);
      const folders = exec.folders.map((folder) => markRaw(folder));
      if (folders.length === 0) {
        throw new Error("Each workspace executor requires at least one folder");
      }
      if (folders.some((folder) => folder.executorId !== exec.executorId)) {
        throw new Error("Workspace executor folder does not match its executorId");
      }
      const prefix = exec.prefix?.trim() || undefined;
      result.push({
        ...(exec.executorId !== undefined ? { executorId: exec.executorId } : {}),
        ...(prefix !== undefined ? { prefix } : {}),
        folders,
      });
    }
    return result;
  }
  if (options.folders !== undefined) {
    return groupFoldersByExecutor(options.folders);
  }
  return [];
}

export interface WorkspacePatch {
  readonly name?: string;
  readonly executors?: readonly WorkspaceExecutor[];
  readonly defaultPresetId?: string | undefined;
}

export type WorkspaceFileOperation =
  | { readonly type: "create" | "delete"; readonly path: OsFsPath }
  | { readonly type: "rename"; readonly oldPath: OsFsPath; readonly path: OsFsPath };

export type WorkspaceFileOperationListener = (
  operation: WorkspaceFileOperation,
  owner: { readonly workspaceId: WorkspaceId | undefined; readonly roots: readonly OsFsPath[] },
) => void;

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
  rpc?: RpcClient<typeof WorkspaceBrowseRpcContract>;
  readonly effect: EffectScope;
}

export class UiWorkspaceService {
  readonly hooks: WorkspaceHooks = {
    activeContext: new HookSlot(),
  };
  readonly activeWorkspaceId: Ref<WorkspaceId>;
  readonly workspaces: ComputedRef<readonly Workspace[]>;
  readonly synced: ComputedRef<boolean>;
  readonly currentWorkspace: ComputedRef<Workspace | undefined>;

  private readonly currentScope = inject(CurrentScope);
  private readonly gateway = optionalInject(UiGatewayService);
  private readonly storage = inject(UiStorageService);
  private readonly rpc = inject(RpcClientService).use(WorkspaceBrowseRpcContract);
  private readonly workspaceSync = inject(StateSyncClientService).use(WorkspaceStateSyncContract);
  private readonly remoteSyncs = shallowReactive(new Map<string, RemoteWorkspaceEntry>());
  private readonly fallbackRpcEffect = effectScope(true);
  private readonly fallbackBrowseRpcs = new Map<
    string,
    RpcClient<typeof WorkspaceBrowseRpcContract>
  >();
  private readonly local = this.storage.use("core:ui-workspace:local", {
    activeWorkspaceId: brandedSchema<WorkspaceId>(z.string()).default(brand<WorkspaceId>("default")),
  });

  private readonly rootScopes = new Map<
    string,
    { readonly scope: Scope; readonly service: WorkspaceRootService }
  >();
  private readonly workspaceScopes = new Map<WorkspaceId, Scope>();
  private readonly operationListeners = new Set<WorkspaceFileOperationListener>();
  private readonly changeListeners = new Set<FileChangeListener>();
  private disposed = false;

  readonly activeRoots: ComputedRef<OsFsPath[]> = computed(() => {
    const current = this.getActiveContext();
    if (current) {
      if (current.roots && current.roots.length > 0) {
        return [...current.roots];
      }
      const ws = this.getWorkspace(current.workspaceId) ?? this.currentWorkspace.value;
      if (ws) return [...workspaceFolders(ws)];
    }
    const workspace = this.currentWorkspace.value;
    return workspace ? [...workspaceFolders(workspace)] : [];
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

    onServiceInit(() => {
      const gateway = this.gateway;
      if (gateway) {
        const stopRemote = watch(
          () => gateway.harnesses.value,
          (harnesses) => {
            const defaultId = gateway.defaultHarnessId.value;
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
              const scope = gateway.scope(harness.harnessId);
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
              this.fallbackBrowseRpcs.delete(id);
              for (const [key, entry] of this.rootScopes) {
                if (entry.service.root.harnessId !== id) continue;
                this.rootScopes.delete(key);
                entry.scope.dispose();
              }
              remote.effect.stop();
            }
          },
          { immediate: true },
        );
        onScopeDispose(stopRemote);
      }

      const stopRoots = watch(
        () => this.activeRoots.value,
        (roots) => {
          const activeKeys = new Set(roots.map((root) => root.key));
          for (const [key, entry] of this.rootScopes) {
            if (activeKeys.has(key)) continue;
            this.rootScopes.delete(key);
            entry.scope.dispose();
          }
          for (const root of roots) {
            const service = this.getRoot(root);
            if (!service.getDirResult("") && !service.getDirError("")) {
              void service.loadDir("").catch(() => {});
            }
          }
        },
        { immediate: true },
      );
      onScopeDispose(stopRoots);
    });

    onScopeDispose(() => {
      this.disposed = true;
      this.changeListeners.clear();
      for (const scope of this.workspaceScopes.values()) scope.dispose();
      this.workspaceScopes.clear();
      for (const entry of this.rootScopes.values()) {
        entry.scope.dispose();
      }
      this.rootScopes.clear();
      for (const remote of this.remoteSyncs.values()) {
        remote.effect.stop();
      }
      this.remoteSyncs.clear();
      this.fallbackBrowseRpcs.clear();
      this.fallbackRpcEffect.stop();
    });
  }

  private getActiveContext(): WorkspaceActiveContext | undefined {
    return this.hooks.activeContext.run(undefined, () => undefined);
  }

  getRemoteInfo(
    workspaceId: WorkspaceId,
  ): { readonly harnessId: string; readonly name: string } | undefined {
    for (const remote of this.remoteSyncs.values()) {
      if (remote.sync.items.items.some((item) => item.id === workspaceId)) {
        return { harnessId: remote.harnessId, name: remote.name };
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

  private getBrowseRpcForHarness(
    harnessId: string | undefined,
  ): RpcClient<typeof WorkspaceBrowseRpcContract> {
    if (!harnessId) return this.rpc;
    const defaultId = this.gateway?.defaultHarnessId.value;
    if (defaultId && harnessId === defaultId) return this.rpc;
    const remote = this.remoteSyncs.get(harnessId);
    if (remote) {
      if (!remote.rpc) {
        remote.rpc = remote.effect.run(() =>
          remote.scope.get(RpcClientService).use(WorkspaceBrowseRpcContract),
        )!;
      }
      return remote.rpc;
    }
    if (this.gateway && defaultId) {
      let client = this.fallbackBrowseRpcs.get(harnessId);
      if (!client) {
        client = this.fallbackRpcEffect.run(() =>
          this.gateway!.scope(harnessId).get(RpcClientService).use(WorkspaceBrowseRpcContract),
        )!;
        this.fallbackBrowseRpcs.set(harnessId, client);
      }
      return client;
    }
    return this.rpc;
  }

  private getBrowseRpcForSession(
    workspaceId: WorkspaceId | undefined,
    fallbackHarnessId?: string,
  ): RpcClient<typeof WorkspaceBrowseRpcContract> {
    const harnessId =
      (workspaceId !== undefined ? this.getRemoteInfo(workspaceId)?.harnessId : undefined) ??
      (workspaceId !== undefined
        ? workspaceFolders(this.getWorkspace(workspaceId))[0]?.harnessId
        : undefined) ??
      this.activeRoots.value[0]?.harnessId ??
      fallbackHarnessId;
    return this.getBrowseRpcForHarness(harnessId);
  }

  getRoot(root: OsFsPath): WorkspaceRootService {
    if (this.disposed) throw new Error("UiWorkspaceService is disposed");
    const cacheKey = root.key;
    const existing = this.rootScopes.get(cacheKey);
    if (existing) return existing.service;

    const remote = this.remoteSyncs.get(root.harnessId);
    const defaultId = this.gateway?.defaultHarnessId.value;
    const parentScope =
      remote?.scope ??
      (this.gateway && defaultId && root.harnessId !== defaultId
        ? this.gateway.scope(root.harnessId)
        : this.currentScope);
    const scope = parentScope.createChild({ id: `workspace-root:${cacheKey}` });
    scope.provide(WorkspaceRootService, createDescriptor(WorkspaceRootService, markRaw(root)));
    const service = scope.get(WorkspaceRootService);
    service.onFileChange((event, sourceRoot) => {
      for (const listener of this.changeListeners) {
        listener(event, sourceRoot);
      }
    });
    this.rootScopes.set(cacheKey, { scope, service });
    return service;
  }

  captureFileOperation(): (operation: WorkspaceFileOperation) => void {
    const owner = {
      workspaceId: this.getActiveContext()?.workspaceId ?? this.currentWorkspace.value?.id,
      roots: [...this.activeRoots.value],
    };
    return (operation) => {
      for (const listener of this.operationListeners) listener(operation, owner);
    };
  }

  onFileOperation(listener: WorkspaceFileOperationListener): () => void {
    this.operationListeners.add(listener);
    return () => {
      this.operationListeners.delete(listener);
    };
  }

  onFileChange(listener: FileChangeListener): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  addRoot(root: OsFsPath): void {
    const current = this.getActiveContext();
    if (!current) {
      const workspace = this.currentWorkspace.value;
      if (workspace) this.addFolder(workspace.id, root);
      else this.openFolder(root);
      return;
    }
    if (!current.roots && this.getWorkspace(current.workspaceId)) {
      this.addFolder(current.workspaceId, root);
      return;
    }
    const next = [...this.activeRoots.value];
    if (next.some((item) => item.equals(root))) return;
    next.push(root);
    void this.getBrowseRpcForSession(current.workspaceId, root.harnessId)
      .setSessionRoots({ sessionId: current.id, roots: next })
      .catch(console.error);
  }

  removeRoot(root: OsFsPath): void {
    const current = this.getActiveContext();
    if (!current) {
      const workspace = this.currentWorkspace.value;
      if (workspace) this.removeFolder(workspace.id, root);
      return;
    }
    if (!current.roots && this.getWorkspace(current.workspaceId)) {
      this.removeFolder(current.workspaceId, root);
      return;
    }
    const next = this.activeRoots.value.filter((item) => !item.equals(root));
    if (next.length === 0) return;
    void this.getBrowseRpcForSession(current.workspaceId, root.harnessId)
      .setSessionRoots({ sessionId: current.id, roots: next })
      .catch(console.error);
  }

  reorderRoots(roots: readonly OsFsPath[]): void {
    const current = this.getActiveContext();
    if (!current) return;
    void this.getBrowseRpcForSession(current.workspaceId, roots[0]?.harnessId)
      .setSessionRoots({ sessionId: current.id, roots: [...roots] })
      .catch(console.error);
  }

  getWorkspace(id: WorkspaceId): Workspace | undefined {
    return this.workspaces.value.find((item) => item.id === id);
  }

  createWorkspace(options: {
    readonly name?: string;
    readonly folders?: readonly OsFsPath[];
    readonly executors?: readonly WorkspaceExecutor[];
    readonly defaultPresetId?: string;
  }): Workspace {
    const executors = normalizeExecutors(options);
    const workspace: Workspace = {
      id: brand<WorkspaceId>(crypto.randomUUID()),
      name: options.name?.trim() || "New workspace",
      executors,
      defaultPresetId: options.defaultPresetId || undefined,
    };
    this.workspaceSync.items.items.push(workspace);
    this.local.activeWorkspaceId = workspace.id;
    return workspace;
  }

  async createRemoteWorkspace(
    harnessId: string,
    options: {
      readonly name?: string;
      readonly folders?: readonly OsFsPath[];
      readonly executors?: readonly WorkspaceExecutor[];
      readonly defaultPresetId?: string;
    },
  ): Promise<Workspace> {
    const executors = normalizeExecutors(options);
    const folders = executors.flatMap((exec) => exec.folders);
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
    const existing =
      folders.length > 0
        ? remote.sync.items.items.find((ws) => {
            const wsFolders = workspaceFolders(ws);
            return (
              wsFolders.length === folders.length &&
              folders.every((folder, index) => wsFolders[index]?.equals(folder))
            );
          })
        : undefined;
    if (existing) {
      this.local.activeWorkspaceId = existing.id;
      return existing;
    }
    const workspace: Workspace = {
      id: brand<WorkspaceId>(`remote-${crypto.randomUUID()}`),
      name: options.name?.trim() || "Remote workspace",
      executors,
      defaultPresetId: options.defaultPresetId || undefined,
    };
    remote.sync.items.items.push(workspace);
    this.local.activeWorkspaceId = workspace.id;
    return workspace;
  }

  openFolder(folder: OsFsPath): Workspace {
    const existing = this.workspaces.value.find((item) =>
      workspaceFolders(item).some((candidate) => candidate.equals(folder)),
    );
    if (existing) {
      this.local.activeWorkspaceId = existing.id;
      return existing;
    }
    const defaultId = this.gateway?.defaultHarnessId.value;
    const remote =
      !defaultId || folder.harnessId !== defaultId
        ? this.remoteSyncs.get(folder.harnessId)
        : undefined;
    if (remote) {
      const workspace: Workspace = {
        id: brand<WorkspaceId>(`remote-${crypto.randomUUID()}`),
        name: folder.basename || "Remote workspace",
        executors: [
          {
            ...(folder.executorId !== undefined ? { executorId: folder.executorId } : {}),
            folders: [markRaw(folder)],
          },
        ],
      };
      remote.sync.items.items.push(workspace);
      this.local.activeWorkspaceId = workspace.id;
      return workspace;
    }
    if (defaultId && folder.harnessId !== defaultId) {
      throw new Error(`Remote harness '${folder.harnessId}' is not connected`);
    }
    return this.createWorkspace({ name: folder.basename, folders: [folder] });
  }

  duplicateWorkspace(sourceId: WorkspaceId): Workspace | undefined {
    const source = this.getWorkspace(sourceId);
    if (!source) return undefined;
    const clonedExecutors = source.executors.map((exec) => ({
      ...exec,
      folders: exec.folders.map((folder) => markRaw(folder)),
    }));
    if (this.getRemoteInfo(sourceId)) {
      const copy: Workspace = {
        ...source,
        id: brand<WorkspaceId>(`remote-${crypto.randomUUID()}`),
        name: `${source.name} (Copy)`,
        executors: clonedExecutors,
      };
      this.getSyncForWorkspace(sourceId).items.items.push(copy);
      this.local.activeWorkspaceId = copy.id;
      return copy;
    }
    return this.createWorkspace({
      name: `${source.name} (Copy)`,
      executors: clonedExecutors,
      defaultPresetId: source.defaultPresetId,
    });
  }

  updateWorkspace(id: WorkspaceId, patch: WorkspacePatch): boolean {
    const list = this.getSyncForWorkspace(id).items.items;
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return false;
    const current = list[index]!;
    let next: Workspace = current;

    if ("name" in patch) {
      const trimmed = patch.name?.trim();
      if (!trimmed) return false;
      next = { ...next, name: trimmed };
    }

    if ("executors" in patch) {
      if (patch.executors === undefined) return false;
      const seenExecutors = new Set<FsExecutorId | undefined>();
      const seenFolders = new Set<string>();
      const normalized: WorkspaceExecutor[] = [];
      for (const exec of patch.executors) {
        if (seenExecutors.has(exec.executorId)) return false;
        seenExecutors.add(exec.executorId);
        if (exec.folders.length === 0) return false;
        const folders: OsFsPath[] = [];
        for (const rawFolder of exec.folders) {
          if (rawFolder.executorId !== exec.executorId) return false;
          if (seenFolders.has(rawFolder.key)) return false;
          seenFolders.add(rawFolder.key);
          folders.push(markRaw(rawFolder));
        }
        const prefix = exec.prefix?.trim() || undefined;
        normalized.push({
          ...(exec.executorId !== undefined ? { executorId: exec.executorId } : {}),
          ...(prefix !== undefined ? { prefix } : {}),
          folders,
        });
      }
      next = { ...next, executors: normalized };
    }

    if ("defaultPresetId" in patch) {
      const defaultPresetId = patch.defaultPresetId?.trim() || undefined;
      next = { ...next, defaultPresetId };
    }

    list[index] = next;
    return true;
  }

  addFolder(id: WorkspaceId, folder: OsFsPath): boolean {
    const list = this.getSyncForWorkspace(id).items.items;
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return false;
    const current = list[index]!;
    if (workspaceFolders(current).some((item) => item.equals(folder))) return false;
    const raw = markRaw(folder);
    const execIndex = current.executors.findIndex((exec) => exec.executorId === raw.executorId);
    const nextExecutors =
      execIndex >= 0
        ? current.executors.map((exec, idx) =>
            idx === execIndex ? { ...exec, folders: [...exec.folders, raw] } : exec,
          )
        : [
            ...current.executors,
            {
              ...(raw.executorId !== undefined ? { executorId: raw.executorId } : {}),
              folders: [raw],
            },
          ];
    list[index] = { ...current, executors: nextExecutors };
    return true;
  }

  removeFolder(id: WorkspaceId, folder: OsFsPath): void {
    const list = this.getSyncForWorkspace(id).items.items;
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return;
    const current = list[index]!;
    let changed = false;
    const nextExecutors: WorkspaceExecutor[] = [];
    for (const exec of current.executors) {
      const remaining = exec.folders.filter((item) => !item.equals(folder));
      if (remaining.length !== exec.folders.length) changed = true;
      if (remaining.length > 0) {
        nextExecutors.push(remaining.length === exec.folders.length ? exec : { ...exec, folders: remaining });
      }
    }
    if (!changed) return;
    list[index] = { ...current, executors: nextExecutors };
  }

  scope(workspaceId = this.activeWorkspaceId.value): Scope {
    if (this.disposed) throw new Error("UiWorkspaceService is disposed");
    const id = workspaceId || brand<WorkspaceId>("default");
    let child = this.workspaceScopes.get(id);
    if (!child) {
      child = this.currentScope.createChild({ id: `workspace:${id}` });
      this.workspaceScopes.set(id, child);
    }
    return child;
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
    this.storage.scope("workspace", id).clear();
    if (this.local.activeWorkspaceId === id) {
      this.local.activeWorkspaceId = list[0]?.id ?? brand<WorkspaceId>("default");
    }
  }
}

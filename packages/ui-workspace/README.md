```ts
// Workspace / WorkspaceExecutor / WorkspaceSchema / workspaceFolders re-exported from @harness/workspace-catalog/types

type FileChangeListener = (event: WorkspaceWatchEvent, sourceRoot: OsFsPath) => void;

class WorkspaceRootService {
  readonly root: OsFsPath;
  isLoadingDir(relativePath?: string): boolean;
  getDirResult(relativePath?: string): ReadDirResult | undefined;
  getDirError(relativePath?: string): string | undefined;
  refreshDir(relativePath?: string): void;
  loadDir(relativePath?: string, force?: boolean): Promise<ReadDirResult>;
  searchFiles(query: string, signal?: AbortSignal): Promise<SearchFilesResult>;
  onFileChange(listener: FileChangeListener): () => void;
}

interface WorkspaceActiveContext {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly roots?: readonly OsFsPath[];
}

interface WorkspaceSetupInput {
  readonly id: WorkspaceId;
  readonly scope: Scope;
}

// Extensible: override active context, open workspace views, and setup child workspace scopes
interface WorkspaceHooks {
  readonly activeContext: HookSlot<void, WorkspaceActiveContext | undefined>;
  readonly open: HookSlot<WorkspaceId, boolean | void>;
  readonly setup: HookSlot<WorkspaceSetupInput>;
}

interface WorkspacePatch {
  readonly name?: string;
  readonly executors?: readonly WorkspaceExecutor[];
  readonly defaultPresetId?: string | undefined;
}

class UiWorkspaceManagerService {
  readonly hooks: WorkspaceHooks;
  readonly activeWorkspaceId: Ref<WorkspaceId>;
  readonly workspaces: ComputedRef<readonly Workspace[]>;
  readonly synced: ComputedRef<boolean>;
  readonly currentWorkspace: ComputedRef<Workspace | undefined>;
  readonly activeRoots: ComputedRef<OsFsPath[]>;

  getRemoteInfo(workspaceId: WorkspaceId): { readonly harnessId: string; readonly name: string } | undefined;
  getRoot(root: OsFsPath): WorkspaceRootService; // Keyed by root.key, scoped directly to root.harnessId
  getWorkspace(id: WorkspaceId): Workspace | undefined;
  open(id: WorkspaceId): boolean; // Invoke open hooks for a workspace view
  createWorkspace(options: { name?: string; folders?: readonly OsFsPath[]; executors?: readonly WorkspaceExecutor[]; defaultPresetId?: string }): Workspace;
  createRemoteWorkspace(harnessId: string, options: { name?: string; folders?: readonly OsFsPath[]; executors?: readonly WorkspaceExecutor[]; defaultPresetId?: string }): Promise<Workspace>;
  openFolder(folder: OsFsPath): Workspace;
  duplicateWorkspace(sourceId: WorkspaceId): Workspace | undefined;
  updateWorkspace(id: WorkspaceId, patch: WorkspacePatch): boolean; // Validates and applies partial workspace updates (name, executors, defaultPresetId)
  scope(workspaceId?: WorkspaceId): Scope;
  removeWorkspace(id: WorkspaceId): void;
}

class UiWorkspaceService {
  readonly id: WorkspaceId;
  readonly workspace: ComputedRef<Workspace | undefined>;
  readonly roots: ComputedRef<readonly OsFsPath[]>;
  readonly remote: ComputedRef<{ readonly harnessId: string; readonly name: string } | undefined>;
  readonly synced: ComputedRef<boolean>;
  getRoot(root: OsFsPath): WorkspaceRootService;
  addFolder(folder: OsFsPath): boolean;
  removeFolder(folder: OsFsPath): void;
}

// Extensible: rows appended to the workspace settings editor; contributions use its vs-setting-* row classes
const WorkspaceSettingsSlot: UiSlot<{ readonly workspaceId: WorkspaceId }>;
```

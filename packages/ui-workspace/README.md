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

// Extensible: override active context for workspace roots and file operations
interface WorkspaceHooks {
  readonly activeContext: HookSlot<void, WorkspaceActiveContext | undefined>;
}

interface WorkspacePatch {
  readonly name?: string;
  readonly executors?: readonly WorkspaceExecutor[];
  readonly defaultPresetId?: string | undefined;
}

type WorkspaceFileOperation =
  | { readonly type: "create" | "delete"; readonly path: OsFsPath }
  | { readonly type: "rename"; readonly oldPath: OsFsPath; readonly path: OsFsPath };

type WorkspaceFileOperationListener = (
  operation: WorkspaceFileOperation,
  owner: { readonly workspaceId: WorkspaceId | undefined; readonly roots: readonly OsFsPath[] },
) => void;

class UiWorkspaceService {
  readonly hooks: WorkspaceHooks;
  readonly activeWorkspaceId: Ref<WorkspaceId>;
  readonly workspaces: ComputedRef<readonly Workspace[]>;
  readonly synced: ComputedRef<boolean>;
  readonly currentWorkspace: ComputedRef<Workspace | undefined>;
  readonly activeRoots: ComputedRef<OsFsPath[]>;

  getRemoteInfo(workspaceId: WorkspaceId): { readonly harnessId: string; readonly name: string } | undefined;
  getRoot(root: OsFsPath): WorkspaceRootService; // Keyed by root.key, scoped directly to root.harnessId
  captureFileOperation(): (operation: WorkspaceFileOperation) => void;
  onFileOperation(listener: WorkspaceFileOperationListener): () => void;
  onFileChange(listener: FileChangeListener): () => void;
  addRoot(root: OsFsPath): void;
  removeRoot(root: OsFsPath): void;
  reorderRoots(roots: readonly OsFsPath[]): void;
  getWorkspace(id: WorkspaceId): Workspace | undefined;
  createWorkspace(options: { name?: string; folders?: readonly OsFsPath[]; executors?: readonly WorkspaceExecutor[]; defaultPresetId?: string }): Workspace;
  createRemoteWorkspace(harnessId: string, options: { name?: string; folders?: readonly OsFsPath[]; executors?: readonly WorkspaceExecutor[]; defaultPresetId?: string }): Promise<Workspace>;
  openFolder(folder: OsFsPath): Workspace;
  duplicateWorkspace(sourceId: WorkspaceId): Workspace | undefined;
  updateWorkspace(id: WorkspaceId, patch: WorkspacePatch): boolean; // Validates and applies partial workspace updates (name, executors, defaultPresetId)
  addFolder(id: WorkspaceId, folder: OsFsPath): boolean;
  removeFolder(id: WorkspaceId, folder: OsFsPath): void;
  scope(workspaceId?: WorkspaceId): Scope;
  removeWorkspace(id: WorkspaceId): void;
}

// Extensible: rows appended to the workspace settings editor; contributions use its vs-setting-* row classes
const WorkspaceSettingsSlot: UiSlot<{ readonly workspaceId: WorkspaceId }>;
```

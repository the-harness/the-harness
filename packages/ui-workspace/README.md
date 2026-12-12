```ts
// Workspace / WorkspaceSchema re-exported from @harness/workspace-catalog/types

const WorkspaceStateSyncContract: StateSyncContract<{
  readonly items: StateSyncArrayEndpoint<z.ZodType<Workspace>>;
}>

type FileChangeListener = (event: WorkspaceWatchEvent, sourceRoot: string) => void; // sourceRoot is the WorkspaceRootService.root that emitted the notification

class WorkspaceRootService {
  readonly root: string;
  isLoadingDir(relativePath?: string): boolean;
  getDirResult(relativePath?: string): ReadDirResult | undefined;
  getDirError(relativePath?: string): string | undefined; // Reason for most recent dir read failure (e.g. missing dir); cleared after successful read
  loadDir(relativePath?: string, force?: boolean): Promise<ReadDirResult>;
  searchFiles(query: string, signal?: AbortSignal): Promise<{ paths: string[]; truncated: boolean }>; // Fuzzy filename/path search, up to 200 results per root; follows explorer exclusions.
  readFile(relativePath: string): Promise<ReadFileResult>;
  writeFile(relativePath: string, content: string, expectedMtimeMs?: number): Promise<{ mtimeMs: number; size: number }>;
  createFile(relativePath: string, content?: string): Promise<void>;
  createDir(relativePath: string): Promise<void>;
  renamePath(oldRelativePath: string, newRelativePath: string): Promise<void>; // Resolves after the filesystem rename and refreshes directories asynchronously.
  deletePath(relativePath: string): Promise<void>;
  onFileChange(listener: FileChangeListener): () => void;
}

interface WorkspaceFolderMenuContext {
  readonly workspaceId: WorkspaceId;
  readonly folder?: string;
  readonly canRemove?: boolean; // Disables removing the last folder when false
  readonly edit: () => void;
  readonly remove: () => void;
  readonly add: () => Promise<void>;
}

class UiWorkspaceService {
  readonly folderMenu: Menu<WorkspaceFolderMenuContext, "folder" | "workspace">; // Workspace folder list menu
  readonly fileMenu: Menu<FileMenuContext, "open" | "create" | "clipboard" | "edit" | "workspace" | "view">; // File tree menu; groups define defaults, context provides view actions
  readonly activeRoots: ComputedRef<string[]>; // Ordered working directory list for active Session
  readonly activeWorkspaceId: Ref<WorkspaceId>; // Active Workspace ID (LocalSync)
  readonly workspaces: ComputedRef<readonly Workspace[]>; // Workspace list (StateSync real-time sync and persistence)
  readonly synced: ComputedRef<boolean>; // Whether initial StateSync has completed for Workspace list
  readonly currentWorkspace: ComputedRef<Workspace | undefined>;
  getRoot(root: string): WorkspaceRootService; // Get or create DI Scope service instance for root
  getFileTreeState(contextId: string, roots: readonly string[]): FileTreeState; // Persist file tree expand and selection state per workspace
  addRoot(root: string): void; // Add to current Workspace when no active session, or create one with this folder if none exists
  removeRoot(root: string): void; // Remove from current Workspace when no active session
  reorderRoots(roots: string[]): void;
  onFileChange(listener: FileChangeListener): () => void;
  defaultPickerPath(): string; // Returns initial folder picker path: last picked parent -> current workspace parent -> system ~
  rememberPickedFolder(folder: string): void;
  getWorkspace(id: WorkspaceId): Workspace | undefined;
  getRemoteInfo(workspaceId: WorkspaceId): { readonly harnessId: string; readonly name: string } | undefined;
  createWorkspace(options: { readonly name?: string; readonly folders: readonly string[]; readonly instructions?: string; readonly defaultPresetId?: string }): Workspace; // folders must not be empty
  createRemoteWorkspace(harnessId: string, options: { readonly name?: string; readonly folders: readonly string[]; readonly instructions?: string; readonly defaultPresetId?: string }): Promise<Workspace>;
  openFolder(folder: string): Workspace; // Create or reuse workspace for this absolute path and activate
  duplicateWorkspace(sourceId: WorkspaceId): Workspace | undefined;
  renameWorkspace(id: WorkspaceId, name: string): void;
  addFolder(id: WorkspaceId, folder: string): boolean;
  updateFolder(id: WorkspaceId, index: number, folder: string): boolean;
  removeFolder(id: WorkspaceId, folder: string): void; // Keeps the last folder
  updateInstructions(id: WorkspaceId, instructions: string): void;
  updateDefaultPreset(id: WorkspaceId, presetId: string | undefined): void; // undefined restores following global default
  scope(workspaceId?: WorkspaceId): Scope; // Get or create DI child scope for workspace
  secondarySidebar(workspaceId?: WorkspaceId): SecondarySidebarService; // Get SecondarySidebarService instance for workspace
  removeWorkspace(id: WorkspaceId): void;
}

interface FileMenuTarget {
  readonly root: string;
  readonly relativePath: string;
  readonly isDirectory: boolean;
}
interface FileMenuContext {
  readonly target?: FileMenuTarget;
  readonly treeContextId: string;
  readonly rootCount: number;
  readonly canCollapse: boolean;
  readonly folderActionLabel: string;
  readonly isMac: boolean;
  readonly open: () => Promise<void>;
  readonly create: (kind: "new-file" | "new-folder") => void;
  readonly copyPath: (relative: boolean) => Promise<void>;
  readonly rename: () => Promise<void>;
  readonly delete: () => Promise<void>;
  readonly pickRoot: () => Promise<void>;
  readonly removeRoot: () => void;
  readonly refresh: () => void;
  readonly collapseAll: () => void;
}
```

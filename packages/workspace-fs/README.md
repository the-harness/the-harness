```ts
// @harness/workspace-fs
class WorkspaceBrowseService {
  readDir(root: string, dir: string, showIgnored?: boolean): Promise<NodeReadDirResult>; // .gitignore-filtered directory listing
  searchFiles(root: string, query: string, signal?: AbortSignal): Promise<NodeSearchFilesResult>; // .gitignore-filtered fuzzy file search
}
const NodeWorkspaceBrowseRpcContract: RpcContract<...>; // Z<->W native-string readDir, searchFiles (NodeFsRpcOutcome)

// @harness/workspace-fs/rpc
const WORKSPACE_BROWSE_EXECUTOR_MODULE: RemotePackageDescriptor;
const workspaceRootsField: FieldKey<SessionDigest, readonly OsFsPath[]>;
const WorkspaceBrowseRpcContract: RpcContract<...>; // X<->Z readDir, searchFiles (FsRpcOutcome), setSessionRoots

// @harness/workspace-fs/file-picker-contract
const FilePickerRpcContract: RpcContract<...>; // X<->Z list, createDirectory, resolveSavePath returning OsFsPath (optional executorId)
const NodeFilePickerRpcContract: RpcContract<...>; // Z<->W native-string list, createDirectory, resolveSavePath

// @harness/workspace-fs/setups
function useWorkspaceAccessHooks(): void; // Bridge FsAccessResource(folder | realpath(folder)) -> WorkspaceAccessResource via AccessPolicyService.hooks.parents
function useWorkspaceStateSyncHandlers(): void; // Register WorkspaceCatalog StateSync contract (filters workspaces visible to scoped callers)
function useWorkspaceBrowseRpcHandlers(options?: WorkspaceBrowseRpcHandlersOptions): void; // Register local & remote-executor WorkspaceBrowse RPC handlers
function useFilePickerHandlers(options?: FilePickerHandlersOptions): void; // Register local & remote-executor FilePicker RPC handlers
function useNodeWorkspaceBrowseRpcHandlers(): void; // Register native-string W-side browse RPC handlers
function useNodeFilePickerRpcHandlers(): void; // Register native-string W-side file picker RPC handlers

// @harness/workspace-fs/executor
function setup(): void; // Register WorkspaceBrowseService and W-side browse/file-picker RPC handlers on executor root ServerTransport

// @harness/workspace-fs/ui
class WorkspaceRootService {
  readonly root: OsFsPath;
  constructor(root: OsFsPath);
  isLoadingDir(relativePath?: string): boolean;
  getDirResult(relativePath?: string): ReadDirResult | undefined;
  getDirError(relativePath?: string): string | undefined;
  refreshDir(relativePath?: string): void;
  loadDir(relativePath?: string, force?: boolean): Promise<ReadDirResult>;
  searchFiles(query: string, signal?: AbortSignal): Promise<SearchFilesResult>;
  onFileChange(listener: FileChangeListener): () => void; // Backed by FsService.watch
}
```

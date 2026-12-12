```ts
class WorkspaceFsService {
  listDir(root: string, relativePath: string): Promise<ReadDirResult>;
  readFile(root: string, relativePath: string): Promise<ReadFileResult>;
  readFileStream(root: string, relativePath: string): ReadableStream<Uint8Array>;
  writeFile(root: string, relativePath: string, content: string): Promise<void>;
  writeFileStream(root: string, relativePath: string, stream: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<{ mtimeMs: number; size: number }>;
  createFile(root: string, relativePath: string, content?: string): Promise<void>;
  createDir(root: string, relativePath: string): Promise<void>;
  renamePath(root: string, oldRelativePath: string, newRelativePath: string): Promise<void>;
  deletePath(root: string, relativePath: string): Promise<void>;
  watchRootsStream(roots: readonly string[], signal?: AbortSignal): AsyncGenerator<WorkspaceWatchEvent>;
}

// @harness/workspace-fs/setups
function useWorkspaceStateSyncHandlers(): void; // Register server handlers for Workspace StateSync contract
function useWorkspaceRpcHandlers(): void; // Register server handlers for Workspace Rpc contract
function useWorkspaceStreamHandlers(): void; // Register server handlers for Workspace Stream contract
function useFilePickerHandlers(): void; // Register file picker directory browsing RPC
```

```ts
class WorkspaceRootService {
  readonly root: string;
  constructor(root: string);
  getDir(relativePath: string): ReadDirResult | undefined;
  loadDir(relativePath: string, force?: boolean): Promise<ReadDirResult>;
  readFile(relativePath: string): Promise<ReadFileResult>;
  writeFile(relativePath: string, content: string): Promise<void>;
  createFile(relativePath: string, content?: string): Promise<void>;
  createDir(relativePath: string): Promise<void>;
  renamePath(oldRelativePath: string, newRelativePath: string): Promise<void>;
  deletePath(relativePath: string): Promise<void>;
  onFileChange(listener: FileChangeListener): () => void;
}
```

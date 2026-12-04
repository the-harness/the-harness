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
  watchRoots(roots: readonly string[], signal?: AbortSignal): AsyncIterable<WorkspaceWatchEvent>;
}

function useWorkspaceHandlers(): void; // 注册 Workspace Rpc / Stream / StateSync 契约的服务端实现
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

```ts
// @harness/workspace-fs/file-picker
function useFilePickerHandlers(): void; // 注册文件选择器目录浏览 RPC
```

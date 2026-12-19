```ts
function osFsPathToUri(path: OsFsPath, defaultHarnessId?: string): Uri; // Local default-harness paths map to file://; remote harness/executor paths map to harness-fs://
function fsPathToUri(path: FsPath, defaultHarnessId?: string): Uri;
function uriToOsFsPath(uri: Uri, roots: readonly OsFsPath[], defaultHarnessId?: string): OsFsPath | undefined;

class VscodeTextDocument extends TextDocumentData {
  readonly fsPath: FsPath;
  readonly docKey: string;
}

class VscodeWorkspaceCompatService {
  readonly workspaceFolders: ComputedRef<readonly WorkspaceFolder[]>;
  readonly textDocuments: ComputedRef<readonly VscodeTextDocument[]>;
  readonly onDidChangeWorkspaceFolders: Event<WorkspaceFoldersChangeEvent>;
  readonly onDidOpenTextDocument: Event<VscodeTextDocument>;
  readonly onDidCloseTextDocument: Event<VscodeTextDocument>;
  readonly onDidChangeTextDocument: Event<TextDocumentChangeEvent>;
  readonly onDidSaveTextDocument: Event<VscodeTextDocument>;
  readonly fs: {
    readFile(uri: Uri): Promise<Uint8Array>;
    writeFile(uri: Uri, content: Uint8Array): Promise<void>;
    readDirectory(uri: Uri): Promise<[string, number][]>;
    createDirectory(uri: Uri): Promise<void>;
    delete(uri: Uri): Promise<void>;
    rename(source: Uri, target: Uri): Promise<void>;
  };
  toUri(path: FsPath): Uri;
  resolveOsFsPath(uriOrPath: Uri | string): OsFsPath | undefined;
  getWorkspaceFolder(uri: Uri): WorkspaceFolder | undefined;
  asRelativePath(pathOrUri: string | Uri, includeWorkspaceFolder?: boolean): string;
  openTextDocument(uriOrPath: Uri | string): Promise<VscodeTextDocument>;
  renamePath(from: FsPath, to: FsPath): Promise<void>;
  applyEdit(entries: readonly [Uri, readonly { range: Range; newText: string }[]][]): Promise<boolean>;
}
```

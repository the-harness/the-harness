```ts
class VscodeTextDocument extends TextDocumentData {}

class VscodeWorkspaceCompatService {
  readonly workspaceFolders: readonly WorkspaceFolder[] | undefined;
  readonly textDocuments: readonly VscodeTextDocument[];
  readonly onDidChangeWorkspaceFolders: Event<WorkspaceFoldersChangeEvent>;
  readonly onDidOpenTextDocument: Event<VscodeTextDocument>;
  readonly onDidCloseTextDocument: Event<VscodeTextDocument>;
  readonly onDidChangeTextDocument: Event<TextDocumentChangeEvent>;
  readonly onDidSaveTextDocument: Event<VscodeTextDocument>;
  readonly fs: {
    stat(uri: Uri): Promise<{ type: number; ctime: number; mtime: number; size: number }>;
    readFile(uri: Uri): Promise<Uint8Array>;
    writeFile(uri: Uri, content: Uint8Array): Promise<void>;
    readDirectory(uri: Uri): Promise<[string, number][]>;
    createDirectory(uri: Uri): Promise<void>;
    delete(uri: Uri): Promise<void>;
    rename(source: Uri, target: Uri): Promise<void>;
  };
  getWorkspaceFolder(uri: Uri): WorkspaceFolder | undefined;
  asRelativePath(pathOrUri: string | Uri, includeWorkspaceFolder?: boolean): string;
  openTextDocument(uriOrPathOrOptions?: Uri | string | { language?: string; content?: string }): Promise<VscodeTextDocument>;
  applyEdit(edit: WorkspaceEdit): Promise<boolean>;
}
```

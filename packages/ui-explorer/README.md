```ts
interface FileMenuTarget {
  readonly root: OsFsPath;
  readonly path: OsFsPath;
  readonly relativePath: string;
  readonly isDirectory: boolean;
}

class UiExplorerService {
  readonly fileMenu: Menu<FileMenuContext, "open" | "create" | "clipboard" | "edit" | "workspace" | "view">;
  getFileTreeState(contextId: string, roots: readonly OsFsPath[]): FileTreeState;
  revealFile(path: OsFsPath): Promise<boolean>; // Expand and select an existing file in current workspace without opening editor; returns false if outside workspace or missing
}

// Native command files.reveal(path: OsFsPath): Promise<boolean> delegates to revealFile.
const FilesPanel: Component;

const useFilesRevealCommand: () => void; // Register files.reveal command
const useWorkspaceEditorScope: () => void; // Bind UiEditorService scope predicate to active workspace roots
const useFilesPanel: () => void; // Register Files right panel and Show Files command
const useWorkspaceQuickAccess: () => void; // Register "" (Go to File) Quick Access provider
```

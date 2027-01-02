```ts
interface FileMenuTarget {
  readonly root: OsFsPath;
  readonly path: OsFsPath;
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
  readonly open: (beside?: boolean) => Promise<void>; // Opens the target or its selection in one group.
  readonly create: (kind: "new-file" | "new-folder") => void;
  readonly copyPath: (relative: boolean) => Promise<void>;
  readonly rename: () => Promise<void>;
  readonly delete: () => Promise<void>;
  readonly pickRoot: () => Promise<void>;
  readonly removeRoot: () => void;
  readonly refresh: () => void;
  readonly collapseAll: () => void;
}

type ExplorerShortcuts = Readonly<Record<"openToSide" | "rename" | "delete", KeybindingHandle>>;

type ExplorerFileOperation =
  | { readonly type: "create" | "delete"; readonly path: OsFsPath }
  | { readonly type: "rename"; readonly oldPath: OsFsPath; readonly path: OsFsPath };

interface ExplorerFileOperationEvent {
  readonly operation: ExplorerFileOperation;
  readonly owner: { readonly workspaceId: WorkspaceId; readonly roots: readonly OsFsPath[] };
}

class UiExplorerService {
  constructor(shortcuts?: ExplorerShortcuts); // Shared across workspace instances.
  readonly shortcuts: ExplorerShortcuts | undefined;
  readonly hooks: { readonly fileOperation: HookSlot<ExplorerFileOperationEvent> };
  readonly fileMenu: Menu<FileMenuContext, "open" | "create" | "clipboard" | "edit" | "workspace" | "view">;
  readonly treeState: FileTreeState;
  captureFileOperation(): (operation: ExplorerFileOperation) => void;
  revealFile(path: OsFsPath): Promise<boolean>; // Expand and select an existing file in current workspace without opening editor; returns false if outside workspace or missing
}

// Native command files.reveal(path: OsFsPath): Promise<boolean> delegates to revealFile.
const FilesPanel: Component;

const useFilesRevealCommand: () => void; // Register files.reveal command
const useWorkspaceEditorScope: () => void; // Bind UiEditorService scope predicate to active workspace roots
const useFilesPanel: () => void; // Register Files right panel per workspace and Show Files command
const useWorkspaceQuickAccess: () => void; // Register "" (Go to File) Quick Access provider
```

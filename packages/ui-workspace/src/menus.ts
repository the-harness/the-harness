import { Menu, MenuAction, type MenuShortcut } from "@harness/ui-menu";
import type { WorkspaceId } from "@harness/workspace-catalog/types";

export interface FileMenuTarget {
  readonly root: string;
  readonly relativePath: string;
  readonly isDirectory: boolean;
}

export interface FileMenuContext {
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

export interface WorkspaceFolderMenuContext {
  readonly workspaceId: WorkspaceId;
  readonly folder?: string;
  readonly canRemove?: boolean;
  readonly edit: () => void;
  readonly remove: () => void;
  readonly add: () => Promise<void>;
}

export function createWorkspaceFolderMenu() {
  return new Menu({
    folder: (context: WorkspaceFolderMenuContext) => context.folder === undefined ? [] : [
      new MenuAction({ id: "edit", label: "Edit Folder", run: context.edit }),
      new MenuAction({ id: "copy", label: "Copy Path", run: () => navigator.clipboard.writeText(context.folder!) }),
      new MenuAction({ id: "remove", label: "Remove Folder", disabled: context.canRemove === false, run: context.remove }),
    ],
    workspace: (context: WorkspaceFolderMenuContext) => [
      new MenuAction({ id: "add", label: "Add Folder…", run: context.add }),
    ],
  });
}

export interface FileMenuShortcuts {
  readonly rename?: MenuShortcut;
  readonly delete?: MenuShortcut;
}

export function createFileMenu(shortcuts?: FileMenuShortcuts) {
  return new Menu({
    open: (context: FileMenuContext) => context.target && !context.target.isDirectory ? [
      new MenuAction({ id: "open", label: "Open", run: context.open }),
    ] : [],
    create: (context: FileMenuContext) => context.target && !context.target.isDirectory ? [] : [
      new MenuAction({ id: "new-file", label: "New File", disabled: !context.rootCount, run: () => context.create("new-file") }),
      new MenuAction({ id: "new-folder", label: "New Folder", disabled: !context.rootCount, run: () => context.create("new-folder") }),
    ],
    clipboard: (context: FileMenuContext) => context.target ? [
      new MenuAction({ id: "copy-path", label: "Copy Path", run: () => context.copyPath(false) }),
      new MenuAction({ id: "copy-relative-path", label: "Copy Relative Path", run: () => context.copyPath(true) }),
    ] : [],
    edit: (context: FileMenuContext) => context.target?.relativePath ? [
      new MenuAction({ id: "rename", label: "Rename", shortcut: shortcuts?.rename, run: context.rename }),
      new MenuAction({ id: "delete", label: "Delete…", shortcut: shortcuts?.delete, danger: true, run: context.delete }),
    ] : [],
    workspace: (context: FileMenuContext) => context.target?.relativePath ? [] : [
      new MenuAction({ id: "pick-root", label: `${context.folderActionLabel}…`, run: context.pickRoot }),
      new MenuAction({ id: "remove-root", label: "Remove Folder from Workspace", visible: !!context.target && context.rootCount > 1, run: context.removeRoot }),
    ],
    view: (context: FileMenuContext) => context.target?.relativePath ? [] : [
      new MenuAction({ id: "refresh", label: "Refresh Explorer", disabled: !context.rootCount, run: context.refresh }),
      new MenuAction({ id: "collapse-all", label: "Collapse Folders", disabled: !context.canCollapse, run: context.collapseAll }),
    ],
  });
}

import type { OsFsPath } from "@harness/fs";
import { Menu, MenuAction, type MenuShortcut } from "@harness/ui-menu";

export interface FileMenuTarget {
  readonly root: OsFsPath;
  readonly path: OsFsPath;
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
  readonly open: (beside?: boolean) => Promise<void>;
  readonly create: (kind: "new-file" | "new-folder") => void;
  readonly copyPath: (relative: boolean) => Promise<void>;
  readonly rename: () => Promise<void>;
  readonly delete: () => Promise<void>;
  readonly pickRoot: () => Promise<void>;
  readonly removeRoot: () => void;
  readonly refresh: () => void;
  readonly collapseAll: () => void;
}

export interface FileMenuShortcuts {
  readonly openToSide?: MenuShortcut;
  readonly rename?: MenuShortcut;
  readonly delete?: MenuShortcut;
}

export function createFileMenu(shortcuts?: FileMenuShortcuts) {
  return new Menu({
    open: (context: FileMenuContext) =>
      context.target && !context.target.isDirectory
        ? [
            MenuAction.create({ id: "open", label: "Open", run: () => context.open() }),
            MenuAction.create({
              id: "open-to-side",
              label: "Open to the Side",
              shortcut: shortcuts?.openToSide,
              run: () => context.open(true),
            }),
          ]
        : [],
    create: (context: FileMenuContext) =>
      context.target && !context.target.isDirectory
        ? []
        : [
            MenuAction.create({
              id: "new-file",
              label: "New File",
              disabled: !context.rootCount,
              run: () => context.create("new-file"),
            }),
            MenuAction.create({
              id: "new-folder",
              label: "New Folder",
              disabled: !context.rootCount,
              run: () => context.create("new-folder"),
            }),
          ],
    clipboard: (context: FileMenuContext) =>
      context.target
        ? [
            MenuAction.create({
              id: "copy-path",
              label: "Copy Path",
              run: () => context.copyPath(false),
            }),
            MenuAction.create({
              id: "copy-relative-path",
              label: "Copy Relative Path",
              run: () => context.copyPath(true),
            }),
          ]
        : [],
    edit: (context: FileMenuContext) =>
      context.target?.relativePath
        ? [
            MenuAction.create({
              id: "rename",
              label: "Rename",
              shortcut: shortcuts?.rename,
              run: context.rename,
            }),
            MenuAction.create({
              id: "delete",
              label: "Delete…",
              shortcut: shortcuts?.delete,
              danger: true,
              run: context.delete,
            }),
          ]
        : [],
    workspace: (context: FileMenuContext) =>
      context.target?.relativePath
        ? []
        : [
            MenuAction.create({
              id: "pick-root",
              label: `${context.folderActionLabel}…`,
              run: context.pickRoot,
            }),
            MenuAction.create({
              id: "remove-root",
              label: "Remove Folder from Workspace",
              visible: !!context.target && context.rootCount > 1,
              run: context.removeRoot,
            }),
          ],
    view: (context: FileMenuContext) =>
      context.target?.relativePath
        ? []
        : [
            MenuAction.create({
              id: "refresh",
              label: "Refresh Explorer",
              disabled: !context.rootCount,
              run: context.refresh,
            }),
            MenuAction.create({
              id: "collapse-all",
              label: "Collapse Folders",
              disabled: !context.canCollapse,
              run: context.collapseAll,
            }),
          ],
  });
}

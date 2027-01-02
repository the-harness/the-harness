import type { OsFsPath } from "@harness/fs";
import { Menu, MenuAction } from "@harness/ui-menu";

export interface FilePickerMenuContext {
  readonly directory: OsFsPath;
  readonly path?: OsFsPath;
  readonly directoryEntry: boolean;
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly multiple: boolean;
  readonly includeHidden: boolean;
  readonly open: () => void;
  readonly select: () => void;
  readonly refresh: () => Promise<void>;
  readonly toggleHidden: () => void;
  readonly createFolder: () => void;
}

export function createFilePickerMenu() {
  return new Menu({
    selection: (context: FilePickerMenuContext) => [
      MenuAction.create({
        id: "open-folder",
        label: "Open Folder",
        visible: context.directoryEntry,
        run: context.open,
      }),
      MenuAction.create({
        id: "select",
        label: context.selected && context.multiple ? "Deselect" : "Select",
        visible: context.selectable,
        run: context.select,
      }),
      MenuAction.create({
        id: "copy-path",
        label: "Copy Path",
        run: () => navigator.clipboard.writeText((context.path ?? context.directory).display),
      }),
    ],
    directory: (context: FilePickerMenuContext) => [
      MenuAction.create({ id: "new-folder", label: "New Folder", run: context.createFolder }),
      MenuAction.create({ id: "refresh", label: "Refresh", run: context.refresh }),
      MenuAction.create({
        id: "hidden",
        label: "Show Hidden Files",
        type: "checkbox",
        checked: context.includeHidden,
        run: context.toggleHidden,
      }),
    ],
  });
}

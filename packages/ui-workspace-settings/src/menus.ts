import type { OsFsPath } from "@harness/fs";
import { Menu, MenuAction } from "@harness/ui-menu";
import type { WorkspaceId } from "@harness/workspace-catalog/types";

export interface WorkspaceFolderMenuContext {
  readonly workspaceId: WorkspaceId;
  readonly folder?: OsFsPath;
  readonly canRemove?: boolean;
  readonly edit: () => void;
  readonly remove: () => void;
  readonly add: () => Promise<void>;
}

export function createWorkspaceFolderMenu() {
  return new Menu({
    folder: (context: WorkspaceFolderMenuContext) =>
      context.folder === undefined
        ? []
        : [
            new MenuAction({ id: "edit", label: "Edit Folder…", run: context.edit }),
            new MenuAction({
              id: "copy",
              label: "Copy Path",
              run: () => navigator.clipboard.writeText(context.folder!.display),
            }),
            new MenuAction({
              id: "remove",
              label: "Remove Folder",
              disabled: context.canRemove === false,
              run: context.remove,
            }),
          ],
    workspace: (context: WorkspaceFolderMenuContext) => [
      new MenuAction({ id: "add", label: "Add Folder…", run: context.add }),
    ],
  });
}

// @unocss-include
import { Menu, MenuAction, type MenuShortcut } from "@harness/ui-menu";
import type { TreeAction, TreeNode } from "@harness/ui-components-tree";
import type { WorkspaceId } from "@harness/workspace-catalog/types";

export interface SessionMenuContext {
  readonly node?: TreeNode;
  readonly workspaceId?: WorkspaceId;
  readonly canCollapse: boolean;
  readonly createConversation: () => void;
  readonly open: () => void;
  readonly runAction: (action: TreeAction) => void;
  readonly openFolder?: () => void;
  readonly collapseAll: () => void;
}

export interface SessionMenuShortcuts {
  readonly rename?: MenuShortcut;
}

export function createSessionMenu(shortcuts?: SessionMenuShortcuts) {
  return new Menu({
    actions: (context: SessionMenuContext) => [
      MenuAction.create({
        id: "new-conversation",
        label: "New conversation",
        icon: "i-codicon-add",
        visible: !context.node || context.node.id.startsWith("workspace:"),
        run: context.createConversation,
      }),
      MenuAction.create({
        id: "open",
        label: "Open",
        icon: "i-codicon-go-to-file",
        visible: !!context.node,
        run: context.open,
      }),
      ...(context.node?.actions ?? [])
        .filter((action) => !isDestructive(action))
        .map(
          (action) =>
            MenuAction.create({
              id: action.id,
              label: action.label,
              icon: action.icon,
              shortcut: action.id.startsWith("rename") ? shortcuts?.rename : undefined,
              run: () => context.runAction(action),
            }),
        ),
      MenuAction.create({
        id: "open-folder",
        label: "Create Workspace",
        icon: "i-codicon-new-folder",
        visible: !context.node && !!context.openFolder,
        run: () => context.openFolder?.(),
      }),
      MenuAction.create({
        id: "collapse-all",
        label: "Collapse All",
        icon: "i-codicon-collapse-all",
        visible: !context.node,
        disabled: !context.canCollapse,
        run: context.collapseAll,
      }),
    ],
    destructive: (context: SessionMenuContext) =>
      (context.node?.actions ?? [])
        .filter(isDestructive)
        .map(
          (action) =>
            MenuAction.create({
              id: action.id,
              label: action.label,
              icon: action.icon,
              danger: true,
              run: () => context.runAction(action),
            }),
        ),
  });
}

function isDestructive(action: TreeAction): boolean {
  return action.id === "delete" || action.id === "delete-workspace";
}

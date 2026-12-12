import { MenuAction, Menu, MenuGroup, MenuSubmenu, type MenuItem } from "@harness/ui-menu";
import type { CommentThreadState, CommentAction } from "./main-thread/comments.ts";
import type {
  ContributedCommand,
  ContributedMenuItem,
  ExtensionMenuContributions,
} from "./menu-contributions.ts";

export interface ContributedMenuAction {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly group?: string;
  readonly order?: number;
  readonly enabled?: boolean;
  readonly run: () => void;
}

export function resolveContributedMenuActions(
  items: readonly ContributedMenuItem[],
  commands: readonly ContributedCommand[],
  evaluateWhen: (when: string | undefined) => boolean,
  runCommand: (command: string) => void,
): ContributedMenuAction[] {
  const byId = new Map(commands.map((cmd) => [cmd.command, cmd]));
  const result: ContributedMenuAction[] = [];
  for (const item of items) {
    if (!item.command || !evaluateWhen(item.when)) continue;
    const cmd = byId.get(item.command);
    if (!cmd) continue;
    result.push({
      id: cmd.command,
      title: cmd.title,
      icon: cmd.icon,
      group: item.group,
      order: item.order,
      enabled: evaluateWhen(cmd.enablement),
      run: () => runCommand(cmd.command),
    });
  }
  return result.sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER));
}

export function resolveContributedMenuItems<C = void>(
  items: readonly ContributedMenuItem[],
  contributions: ExtensionMenuContributions,
  evaluateWhen: (when: string | undefined) => boolean,
  runCommand: (command: string) => void,
  seenSubmenus = new Set<string>(),
): MenuItem[] {
  const byId = new Map(contributions.commands.map((cmd) => [cmd.command, cmd]));
  const sorted = [...items]
    .filter((item) => evaluateWhen(item.when))
    .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER));
  const resolved: MenuItem[] = [];
  for (const item of sorted) {
    if (item.command) {
      const cmd = byId.get(item.command);
      if (!cmd) continue;
      resolved.push(
        new MenuAction({
          id: `ext:${cmd.command}`,
          label: cmd.title,
          run: () => runCommand(cmd.command),
        }),
      );
      continue;
    }
    if (item.submenu && !seenSubmenus.has(item.submenu)) {
      const submenuMeta = contributions.submenus[item.submenu];
      const children = contributions.submenusById[item.submenu];
      if (!submenuMeta || !children?.length) continue;
      const nextSeen = new Set(seenSubmenus);
      nextSeen.add(item.submenu);
      const childItems = resolveContributedMenuItems<C>(
        children,
        contributions,
        evaluateWhen,
        runCommand,
        nextSeen,
      );
      if (!childItems.length) continue;
      resolved.push(
        new MenuSubmenu<C>({
          id: `ext-submenu:${submenuMeta.id}`,
          label: submenuMeta.label,
          menu: new Menu<C, "items">({ items: () => childItems }),
        }),
      );
    }
  }
  return resolved;
}

export function appendContributedMenuGroups<C>(
  groups: readonly MenuGroup<C>[],
  groupId: string,
  items: readonly MenuItem[],
): MenuGroup<C>[] {
  if (!items.length) return [...groups];
  return [...groups, new MenuGroup<C>(groupId, () => items)];
}

export interface ExtensionTreeMenuContext {
  readonly viewId: string;
  readonly node?: {
    readonly id: string;
    readonly label: string;
    readonly contextValue?: string;
    readonly collapsibleState: number;
    readonly command?: { readonly command: string };
    readonly resourceUri?: { readonly path: string };
  };
  readonly expanded: boolean;
  readonly canCollapse: boolean;
  readonly open: () => Promise<void>;
  readonly toggle: () => void;
  readonly refresh: () => Promise<void>;
  readonly collapseAll: () => void;
  readonly contributedNodeActions?: readonly ContributedMenuAction[];
  readonly contributedViewActions?: readonly ContributedMenuAction[];
}

export interface CommentMenuContext {
  readonly thread: CommentThreadState;
  readonly comment?: CommentThreadState["comments"][number];
  readonly actions: readonly CommentAction[];
  readonly invoke: (command: string) => Promise<void>;
  readonly reveal: () => Promise<void>;
  readonly toggle: () => Promise<void>;
}

export function createExtensionTreeMenu() {
  return new Menu({
    contributedNode: (context: ExtensionTreeMenuContext) =>
      (context.contributedNodeActions ?? []).map((action) =>
        new MenuAction({ id: `ext-node:${action.id}`, label: action.title, disabled: action.enabled === false, run: action.run }),
      ),
    node: (context: ExtensionTreeMenuContext) => [
      new MenuAction({ id: "open", label: "Open", visible: !!context.node?.command, run: context.open }),
      new MenuAction({ id: "expand", label: context.expanded ? "Collapse" : "Expand", visible: !!context.node?.collapsibleState, run: context.toggle }),
      new MenuAction({ id: "copy-label", label: "Copy Label", visible: !!context.node, run: () => navigator.clipboard.writeText(context.node!.label) }),
      new MenuAction({ id: "copy-path", label: "Copy Path", visible: !!context.node?.resourceUri, run: () => navigator.clipboard.writeText(context.node!.resourceUri!.path) }),
    ],
    contributedView: (context: ExtensionTreeMenuContext) =>
      (context.contributedViewActions ?? []).map((action) =>
        new MenuAction({ id: `ext-view:${action.id}`, label: action.title, disabled: action.enabled === false, run: action.run }),
      ),
    view: (context: ExtensionTreeMenuContext) => [
      new MenuAction({ id: "refresh", label: "Refresh", run: context.refresh }),
      new MenuAction({ id: "collapse-all", label: "Collapse All", disabled: !context.canCollapse, run: context.collapseAll }),
    ],
  });
}

export function createCommentMenu() {
  return new Menu({
    commands: (context: CommentMenuContext) => context.actions.map((action) => new MenuAction({
      id: action.command, label: action.title, disabled: !action.enabled, run: () => context.invoke(action.command),
    })),
    thread: (context: CommentMenuContext) => [
      new MenuAction({ id: "copy", label: context.comment ? "Copy Comment" : "Copy Thread",
        run: () => navigator.clipboard.writeText((context.comment ? [context.comment] : context.thread.comments)
          .map((item) => typeof item.body === "string" ? item.body : item.body.value).join("\n\n")) }),
      new MenuAction({ id: "reveal", label: "Go to File", run: context.reveal }),
      new MenuAction({ id: "collapse", label: context.thread.collapsibleState === 1 ? "Collapse Thread" : "Expand Thread", run: context.toggle }),
    ],
  });
}

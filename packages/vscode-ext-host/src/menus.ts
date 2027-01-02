import { MenuAction, Menu, MenuGroup, MenuSubmenu, type MenuItem } from "@harness/ui-menu";
import type { ExtensionHostClientService } from "./client.ts";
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

const commandMapCache = new WeakMap<
  readonly ContributedCommand[],
  Map<string, ContributedCommand>
>();

function getCommandMap(commands: readonly ContributedCommand[]): Map<string, ContributedCommand> {
  let byId = commandMapCache.get(commands);
  if (!byId) {
    byId = new Map(commands.map((cmd) => [cmd.command, cmd]));
    commandMapCache.set(commands, byId);
  }
  return byId;
}

export function resolveContributedMenuActions(
  items: readonly ContributedMenuItem[],
  commands: readonly ContributedCommand[],
  evaluateWhen: (when: string | undefined) => boolean,
  runCommand: (command: string) => void,
): ContributedMenuAction[] {
  const byId = getCommandMap(commands);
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

export function resolveViewTitleActions(
  host: ExtensionHostClientService,
  viewId: string,
  runCommand: (command: string) => void,
) {
  const { commands, viewTitle } = host.menuContributions;
  return resolveContributedMenuActions(
    viewTitle.filter(item => item.group === "navigation"),
    commands,
    when => host.evaluateWhen(when, { view: viewId }),
    runCommand,
  );
}

export interface ContributedMenuGroup {
  readonly id: string;
  readonly items: readonly MenuItem[];
}

function compareMenuGroupNames(a: string, b: string): number {
  if (a === b) return 0;
  if (a === "navigation") return -1;
  if (b === "navigation") return 1;
  if (a === "") return 1;
  if (b === "") return -1;
  return a < b ? -1 : 1;
}

export function resolveContributedMenuGroups<C = void>(
  items: readonly ContributedMenuItem[],
  contributions: ExtensionMenuContributions,
  evaluateWhen: (when: string | undefined) => boolean,
  runCommand: (command: string) => void,
  seenSubmenus = new Set<string>(),
  seenKeys = new Set<string>(),
): ContributedMenuGroup[] {
  const byId = getCommandMap(contributions.commands);
  const buckets = new Map<string, { item: ContributedMenuItem; index: number }[]>();
  items.forEach((item, index) => {
    if (!evaluateWhen(item.when)) return;
    const groupName = item.group ?? "";
    let list = buckets.get(groupName);
    if (!list) {
      list = [];
      buckets.set(groupName, list);
    }
    list.push({ item, index });
  });

  const groupNames = [...buckets.keys()].sort(compareMenuGroupNames);
  const resolvedGroups: ContributedMenuGroup[] = [];

  for (const groupName of groupNames) {
    const entries = buckets.get(groupName)!;
    entries.sort(
      (a, b) =>
        (a.item.order ?? Number.MAX_SAFE_INTEGER) - (b.item.order ?? Number.MAX_SAFE_INTEGER) ||
        a.index - b.index,
    );
    const resolved: MenuItem[] = [];
    for (const { item } of entries) {
      if (item.command) {
        const key = `cmd:${item.command}`;
        if (seenKeys.has(key)) continue;
        const cmd = byId.get(item.command);
        if (!cmd) continue;
        seenKeys.add(key);
        resolved.push(
          MenuAction.create({
            id: `ext:${cmd.command}`,
            label: cmd.title,
            disabled: !evaluateWhen(cmd.enablement),
            run: () => runCommand(cmd.command),
          }),
        );
        continue;
      }
      if (item.submenu && !seenSubmenus.has(item.submenu)) {
        const key = `sub:${item.submenu}`;
        if (seenKeys.has(key)) continue;
        const submenuMeta = contributions.submenus[item.submenu];
        const children = contributions.submenusById[item.submenu];
        if (!submenuMeta || !children?.length) continue;
        const nextSeen = new Set(seenSubmenus);
        nextSeen.add(item.submenu);
        const childGroups = resolveContributedMenuGroups<C>(
          children,
          contributions,
          evaluateWhen,
          runCommand,
          nextSeen,
        );
        if (!childGroups.length) continue;
        seenKeys.add(key);
        const groupMap = Object.fromEntries(
          childGroups.map((group) => [group.id || "default", () => group.items]),
        );
        resolved.push(
          MenuSubmenu.create<MenuSubmenu<C>>({
            id: `ext-submenu:${submenuMeta.id}`,
            label: submenuMeta.label,
            menu: new Menu<C, string>(groupMap),
          }),
        );
      }
    }
    if (resolved.length) {
      resolvedGroups.push({ id: groupName, items: resolved });
    }
  }
  return resolvedGroups;
}

export function resolveContributedMenuItems<C = void>(
  items: readonly ContributedMenuItem[],
  contributions: ExtensionMenuContributions,
  evaluateWhen: (when: string | undefined) => boolean,
  runCommand: (command: string) => void,
  seenSubmenus = new Set<string>(),
): MenuItem[] {
  return resolveContributedMenuGroups<C>(
    items,
    contributions,
    evaluateWhen,
    runCommand,
    seenSubmenus,
  ).flatMap((group) => group.items);
}

export function appendContributedMenuGroups<C>(
  groups: readonly MenuGroup<C>[],
  groupId: string,
  itemsOrGroups: readonly MenuItem[] | readonly ContributedMenuGroup[],
): MenuGroup<C>[] {
  if (!itemsOrGroups.length) return [...groups];
  const first = itemsOrGroups[0];
  if (first && "items" in first) {
    const contributed = itemsOrGroups as readonly ContributedMenuGroup[];
    return [
      ...groups,
      ...contributed.map(
        (group) => new MenuGroup<C>(`${groupId}:${group.id || "default"}`, () => group.items),
      ),
    ];
  }
  return [...groups, new MenuGroup<C>(groupId, () => itemsOrGroups as readonly MenuItem[])];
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
        MenuAction.create({ id: `ext-node:${action.id}`, label: action.title, disabled: action.enabled === false, run: action.run }),
      ),
    node: (context: ExtensionTreeMenuContext) => [
      MenuAction.create({ id: "open", label: "Open", visible: !!context.node?.command, run: context.open }),
      MenuAction.create({ id: "expand", label: context.expanded ? "Collapse" : "Expand", visible: !!context.node?.collapsibleState, run: context.toggle }),
      MenuAction.create({ id: "copy-label", label: "Copy Label", visible: !!context.node, run: () => navigator.clipboard.writeText(context.node!.label) }),
      MenuAction.create({ id: "copy-path", label: "Copy Path", visible: !!context.node?.resourceUri, run: () => navigator.clipboard.writeText(context.node!.resourceUri!.path) }),
    ],
    contributedView: (context: ExtensionTreeMenuContext) =>
      (context.contributedViewActions ?? []).map((action) =>
        MenuAction.create({ id: `ext-view:${action.id}`, label: action.title, disabled: action.enabled === false, run: action.run }),
      ),
    view: (context: ExtensionTreeMenuContext) => [
      MenuAction.create({ id: "refresh", label: "Refresh", run: context.refresh }),
      MenuAction.create({ id: "collapse-all", label: "Collapse All", disabled: !context.canCollapse, run: context.collapseAll }),
    ],
  });
}

export function createCommentMenu() {
  return new Menu({
    commands: (context: CommentMenuContext) => context.actions.map((action) => MenuAction.create({
      id: action.command, label: action.title, disabled: !action.enabled, run: () => context.invoke(action.command),
    })),
    thread: (context: CommentMenuContext) => [
      MenuAction.create({ id: "copy", label: context.comment ? "Copy Comment" : "Copy Thread",
        run: () => navigator.clipboard.writeText((context.comment ? [context.comment] : context.thread.comments)
          .map((item) => typeof item.body === "string" ? item.body : item.body.value).join("\n\n")) }),
      MenuAction.create({ id: "reveal", label: "Go to File", run: context.reveal }),
      MenuAction.create({ id: "collapse", label: context.thread.collapsibleState === 1 ? "Collapse Thread" : "Expand Thread", run: context.toggle }),
    ],
  });
}

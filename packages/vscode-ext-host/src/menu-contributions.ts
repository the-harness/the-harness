// @unocss-include
import type { ExtensionContributionSnapshot } from "@harness/vscode-contributions";
import { resolveExtensionAssetIconClass } from "@harness/vscode-contributions/asset-icons";

export interface ContributedCommand {
  readonly command: string;
  readonly title: string;
  readonly category?: string;
  readonly icon: string;
  readonly enablement?: string;
}

export interface ContributedKeybinding {
  readonly command: string;
  readonly key: string;
  readonly mac?: string;
  readonly linux?: string;
  readonly win?: string;
  readonly when?: string;
}

export interface ContributedSubmenu {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
}

export interface ContributedMenuItem {
  readonly command?: string;
  readonly submenu?: string;
  readonly when?: string;
  readonly group?: string;
  readonly order?: number;
}

export interface ContributedStatusBarItem {
  readonly id: string;
  readonly name?: string;
  readonly text: string;
  readonly tooltip?: string;
  readonly command?: string;
  readonly alignment: "left" | "right";
  readonly priority: number;
}

export interface ContributedWalkthrough {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly steps: readonly { readonly id: string; readonly title: string }[];
}

export interface ExtensionMenuContributions {
  readonly commands: readonly ContributedCommand[];
  readonly keybindings: readonly ContributedKeybinding[];
  readonly submenus: Readonly<Record<string, ContributedSubmenu>>;
  readonly submenusById: Readonly<Record<string, readonly ContributedMenuItem[]>>;
  readonly statusBarItems: readonly ContributedStatusBarItem[];
  readonly walkthroughs: readonly ContributedWalkthrough[];
  readonly commandPalette: readonly ContributedMenuItem[];
  readonly viewTitle: readonly ContributedMenuItem[];
  readonly viewItemContext: readonly ContributedMenuItem[];
  readonly explorerContext: readonly ContributedMenuItem[];
  readonly editorContext: readonly ContributedMenuItem[];
  readonly editorTitle: readonly ContributedMenuItem[];
  readonly editorContent: readonly ContributedMenuItem[];
  readonly editorTitleContext: readonly ContributedMenuItem[];
  readonly scmTitle: readonly ContributedMenuItem[];
  readonly scmSourceControl: readonly ContributedMenuItem[];
  readonly scmResourceGroupContext: readonly ContributedMenuItem[];
  readonly scmResourceStateContext: readonly ContributedMenuItem[];
}

export const emptyMenuContributions: ExtensionMenuContributions = {
  commands: [],
  keybindings: [],
  submenus: {},
  submenusById: {},
  statusBarItems: [],
  walkthroughs: [],
  commandPalette: [],
  viewTitle: [],
  viewItemContext: [],
  explorerContext: [],
  editorContext: [],
  editorTitle: [],
  editorContent: [],
  editorTitleContext: [],
  scmTitle: [],
  scmSourceControl: [],
  scmResourceGroupContext: [],
  scmResourceStateContext: [],
};

interface RawCommand {
  readonly enablement?: unknown;
  readonly command?: unknown;
  readonly title?: unknown;
  readonly category?: unknown;
  readonly icon?: unknown;
}

interface RawKeybinding {
  readonly command?: unknown;
  readonly key?: unknown;
  readonly mac?: unknown;
  readonly linux?: unknown;
  readonly win?: unknown;
  readonly when?: unknown;
}

interface RawSubmenu {
  readonly id?: unknown;
  readonly label?: unknown;
  readonly icon?: unknown;
}

interface RawMenuItem {
  readonly command?: unknown;
  readonly submenu?: unknown;
  readonly when?: unknown;
  readonly group?: unknown;
}

const knownMenuKeys = new Set([
  "commandPalette",
  "view/title",
  "view/item/context",
  "explorer/context",
  "editor/context",
  "editor/title",
  "editor/content",
  "editor/title/context",
  "scm/title",
  "scm/sourceControl",
  "scm/resourceGroup/context",
  "scm/resourceState/context",
]);

function resolveCodiconAlias(snapshot: ExtensionContributionSnapshot, id: string): string {
  const icons = (
    snapshot.contributes as { icons?: Record<string, { default?: unknown }> } | undefined
  )?.icons;
  const alias = icons?.[id]?.default;
  if (typeof alias === "string") {
    const clean = alias.trim().replace(/^\$\((.+)\)$/, "$1");
    if (/^[a-z0-9-]+$/i.test(clean)) return clean;
  }
  return id;
}

function normalizeIcon(
  icon: unknown,
  snapshot: ExtensionContributionSnapshot,
  fallback: string,
): string {
  const raw =
    typeof icon === "string"
      ? icon
      : typeof icon === "object" && icon !== null && "dark" in icon
        ? (icon as { dark?: unknown }).dark
        : undefined;
  if (typeof raw === "string") {
    const match = /^\$\(([a-z0-9-]+)\)$/i.exec(raw.trim());
    if (match) return `i-codicon-${resolveCodiconAlias(snapshot, match[1]!)}`;
  }
  return resolveExtensionAssetIconClass(snapshot, icon, { mask: false }) ?? fallback;
}

function parseGroup(group: unknown): { readonly group?: string; readonly order?: number } {
  if (typeof group !== "string" || !group) return {};
  const at = group.lastIndexOf("@");
  if (at === -1) return { group };
  const order = Number(group.slice(at + 1));
  return {
    group: group.slice(0, at) || undefined,
    order: Number.isFinite(order) ? order : undefined,
  };
}

function parseMenuList(raw: unknown): ContributedMenuItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ContributedMenuItem[] = [];
  for (const entry of raw as readonly RawMenuItem[]) {
    const command = typeof entry?.command === "string" && entry.command ? entry.command : undefined;
    const submenu = typeof entry?.submenu === "string" && entry.submenu ? entry.submenu : undefined;
    if (!command && !submenu) continue;
    const { group, order } = parseGroup(entry.group);
    items.push({
      command,
      submenu,
      when: typeof entry.when === "string" ? entry.when : undefined,
      group,
      order,
    });
  }
  return items;
}

export function readMenuContributions(
  snapshots: readonly ExtensionContributionSnapshot[],
): ExtensionMenuContributions {
  const commandsById = new Map<string, ContributedCommand>();
  const keybindings: ContributedKeybinding[] = [];
  const submenus: Record<string, ContributedSubmenu> = {};
  const submenusById: Record<string, ContributedMenuItem[]> = {};
  const statusBarItems: ContributedStatusBarItem[] = [];
  const walkthroughs: ContributedWalkthrough[] = [];
  const commandPalette: ContributedMenuItem[] = [];
  const viewTitle: ContributedMenuItem[] = [];
  const viewItemContext: ContributedMenuItem[] = [];
  const explorerContext: ContributedMenuItem[] = [];
  const editorContext: ContributedMenuItem[] = [];
  const editorTitle: ContributedMenuItem[] = [];
  const editorContent: ContributedMenuItem[] = [];
  const editorTitleContext: ContributedMenuItem[] = [];
  const scmTitle: ContributedMenuItem[] = [];
  const scmSourceControl: ContributedMenuItem[] = [];
  const scmResourceGroupContext: ContributedMenuItem[] = [];
  const scmResourceStateContext: ContributedMenuItem[] = [];

  for (const snapshot of snapshots) {
    const contributes = snapshot.contributes as {
      commands?: readonly RawCommand[];
      keybindings?: readonly RawKeybinding[];
      submenus?: readonly RawSubmenu[];
      statusBarItems?: readonly Record<string, unknown>[];
      walkthroughs?: readonly Record<string, unknown>[];
      menus?: Record<string, unknown>;
    };

    for (const raw of contributes.commands ?? []) {
      if (typeof raw?.command !== "string" || !raw.command) continue;
      if (typeof raw.title !== "string" || !raw.title) continue;
      if (commandsById.has(raw.command)) continue;
      commandsById.set(raw.command, {
        command: raw.command,
        title: raw.title,
        enablement: typeof raw.enablement === "string" ? raw.enablement : undefined,
        category: typeof raw.category === "string" && raw.category ? raw.category : undefined,
        icon: normalizeIcon(raw.icon, snapshot, "i-codicon-play"),
      });
    }

    for (const raw of contributes.keybindings ?? []) {
      if (typeof raw?.command !== "string" || !raw.command) continue;
      if (typeof raw.key !== "string" || !raw.key) continue;
      keybindings.push({
        command: raw.command,
        key: raw.key,
        mac: typeof raw.mac === "string" ? raw.mac : undefined,
        linux: typeof raw.linux === "string" ? raw.linux : undefined,
        win: typeof raw.win === "string" ? raw.win : undefined,
        when: typeof raw.when === "string" ? raw.when : undefined,
      });
    }

    for (const raw of contributes.submenus ?? []) {
      if (typeof raw?.id !== "string" || !raw.id) continue;
      if (typeof raw.label !== "string" || !raw.label) continue;
      submenus[raw.id] = {
        id: raw.id,
        label: raw.label,
        icon: raw.icon ? normalizeIcon(raw.icon, snapshot, "") || undefined : undefined,
      };
    }

    for (const raw of contributes.statusBarItems ?? []) {
      if (typeof raw?.id !== "string" || !raw.id) continue;
      if (typeof raw.text !== "string" || !raw.text) continue;
      statusBarItems.push({
        id: raw.id,
        name: typeof raw.name === "string" ? raw.name : undefined,
        text: raw.text,
        tooltip: typeof raw.tooltip === "string" ? raw.tooltip : undefined,
        command: typeof raw.command === "string" ? raw.command : undefined,
        alignment: raw.alignment === "right" ? "right" : "left",
        priority: typeof raw.priority === "number" ? raw.priority : 0,
      });
    }

    for (const raw of contributes.walkthroughs ?? []) {
      if (typeof raw?.id !== "string" || !raw.id) continue;
      if (typeof raw.title !== "string" || !raw.title) continue;
      const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
      walkthroughs.push({
        id: raw.id,
        title: raw.title,
        description: typeof raw.description === "string" ? raw.description : undefined,
        steps: rawSteps
          .filter(
            (s): s is { id: string; title: string } =>
              typeof s?.id === "string" && typeof s?.title === "string",
          )
          .map((s) => ({ id: s.id, title: s.title })),
      });
    }

    const menus = contributes.menus;
    if (menus && typeof menus === "object") {
      commandPalette.push(...parseMenuList(menus["commandPalette"]));
      viewTitle.push(...parseMenuList(menus["view/title"]));
      viewItemContext.push(...parseMenuList(menus["view/item/context"]));
      explorerContext.push(...parseMenuList(menus["explorer/context"]));
      explorerContext.push(...parseMenuList(menus["explorer/context/share"]).map(item => ({ ...item, group: "share" })));
      editorContext.push(...parseMenuList(menus["editor/context"]));
      editorContext.push(...parseMenuList(menus["editor/context/share"]).map(item => ({ ...item, group: "share" })));
      editorTitle.push(...parseMenuList(menus["editor/title"]));
      editorContent.push(...parseMenuList(menus["editor/content"]));
      editorTitleContext.push(...parseMenuList(menus["editor/title/context"]));
      editorTitleContext.push(...parseMenuList(menus["editor/title/context/share"]).map(item => ({ ...item, group: "share" })));
      scmTitle.push(...parseMenuList(menus["scm/title"]));
      scmSourceControl.push(...parseMenuList(menus["scm/sourceControl"]));
      scmResourceGroupContext.push(...parseMenuList(menus["scm/resourceGroup/context"]));
      scmResourceStateContext.push(...parseMenuList(menus["scm/resourceState/context"]));
      for (const [key, value] of Object.entries(menus)) {
        if (knownMenuKeys.has(key)) continue;
        const parsed = parseMenuList(value);
        if (parsed.length) (submenusById[key] ??= []).push(...parsed);
      }
    }
  }

  return {
    commands: Array.from(commandsById.values()),
    keybindings,
    submenus,
    submenusById,
    statusBarItems,
    walkthroughs,
    commandPalette,
    viewTitle,
    viewItemContext,
    explorerContext,
    editorContext,
    editorTitle,
    editorContent,
    editorTitleContext,
    scmTitle,
    scmSourceControl,
    scmResourceGroupContext,
    scmResourceStateContext,
  };
}

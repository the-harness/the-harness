import { defineComponent, effectScope, h, onScopeDispose, watch, type EffectScope } from "vue";
import type { FsPath } from "@harness/fs";
import type { UiEditorService } from "@harness/ui-editor";
import type { UiExplorerService } from "@harness/ui-explorer";
import type { UiKeybindingsService } from "@harness/ui-keybindings";
import type { UiNotificationService } from "@harness/ui-notifications";
import type { ScmMenuContext, UiScmService } from "@harness/ui-scm";
import type { UiStatusBarService } from "@harness/ui-status-bar";
import { FileEditorTabDescriptor } from "@harness/ui-editor";
import type { TabDescriptor, UiTabsService } from "@harness/ui-tabs";
import type { ViewTitleAction } from "@harness/ui-components-view";
import type { UiPanelService } from "@harness/ui-panel";
import type { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { Uri } from "@harness/vscode-types";
import { fsPathToUri } from "@harness/vscode-workspace-compat";
import type { ExtensionHostClientService } from "./client.ts";
import { parseWorkspaceUri, uriBasename } from "./workspace-uri.ts";
import ExtensionViewSection from "./components/ExtensionViewSection.vue";
import {
  formatKeybinding,
  matchesKeyChord,
  parseKeybinding,
  platformKeybinding,
} from "./keybindings.ts";
import {
  appendContributedMenuGroups,
  resolveContributedMenuActions,
  resolveContributedMenuGroups,
} from "./menus.ts";

export function buildExtHostQuickAccessItems(
  extHost: ExtensionHostClientService,
  notifications: UiNotificationService,
) {
  const { commands, commandPalette, keybindings, walkthroughs } = extHost.menuContributions;
  const shortcutByCommand = new Map<string, string>();
  for (const kb of keybindings) {
    if (!shortcutByCommand.has(kb.command)) {
      shortcutByCommand.set(kb.command, formatKeybinding(platformKeybinding(kb)));
    }
  }
  const paletteByCommand = new Map<string, (typeof commandPalette)[number][]>();
  for (const item of commandPalette) {
    if (!item.command) continue;
    let list = paletteByCommand.get(item.command);
    if (!list) {
      list = [];
      paletteByCommand.set(item.command, list);
    }
    list.push(item);
  }
  const commandActions = commands
    .filter((cmd) => {
      if (!extHost.evaluateWhen(cmd.enablement)) return false;
      const rules = paletteByCommand.get(cmd.command);
      if (!rules?.length) return true;
      return rules.some((rule) => extHost.evaluateWhen(rule.when));
    })
    .map((cmd) => {
      const shortcut = shortcutByCommand.get(cmd.command);
      return {
        id: cmd.command,
        title: cmd.category ? `${cmd.category}: ${cmd.title}` : cmd.title,
        icon: cmd.icon ?? "i-codicon-symbol-event",
        shortcut: shortcut ? { formatted: { value: shortcut } } : undefined,
        run: () => void extHost.executeCommand(cmd.command),
      };
    });
  const walkthroughActions = walkthroughs.map((wt) => ({
    id: `workbench.openWalkthrough:${wt.id}`,
    title: `Welcome: Open Walkthrough: ${wt.title}`,
    icon: "i-codicon-book",
    run: () => {
      const steps = wt.steps.map((s, i) => `${i + 1}. ${s.title}`).join("\n");
      notifications.notify(
        `${wt.title}${wt.description ? ` — ${wt.description}` : ""}${steps ? `\n${steps}` : ""}`,
      );
    },
  }));
  return [...commandActions, ...walkthroughActions];
}

export function watchExtHostViewContainers(
  extHost: ExtensionHostClientService,
  secondarySidebar: UiSecondarySidebarService,
  bottomPanel: UiPanelService,
): void {
  let containerScope: EffectScope | undefined;
  let lastKey = "";
  onScopeDispose(() => containerScope?.stop());
  watch(
    () =>
      extHost.viewContainers
        .map((container) => ({
          container,
          views: container.views.filter((view) =>
            extHost.evaluateWhen(view.when, { view: view.id }),
          ),
        }))
        .filter((entry) => entry.views.length > 0),
    (entries) => {
      const nextKey = entries
        .map(
          ({ container, views }) =>
            `${container.id}\0${container.title}\0${container.icon}\0${container.location}\0${views.map((v) => `${v.id}:${v.type}:${v.name}`).join(",")}`,
        )
        .join("\n");
      if (containerScope && nextKey === lastKey) return;
      lastKey = nextKey;
      const previousScope = containerScope;
      containerScope = effectScope();
      if (entries.length) {
        containerScope.run(() => {
          for (const { container, views } of entries) {
            const target = container.location === "below" ? bottomPanel : secondarySidebar;
            const panelId = `ext-view-container:${container.id}`;
            target.usePanel({
              id: panelId,
              title: container.title,
              icon: container.icon,
            });
            for (const view of views) {
              const component = defineComponent({
                name: `ExtViewSection_${view.id}`,
                setup: () => () => h(ExtensionViewSection, { viewId: view.id, type: view.type }),
              });
              target.useSection({
                id: view.id,
                panelId,
                get title() {
                  if (view.type === "webview") {
                    const panelTitle = extHost.webviewPanels.get(`wv-${view.id}`)?.title;
                    return panelTitle && panelTitle !== view.id ? panelTitle : view.name;
                  }
                  if (view.type === "tree") {
                    return extHost.treeViews.get(view.id)?.title ?? view.name;
                  }
                  return view.name;
                },
                get titleActions(): ViewTitleAction[] {
                  const { commands, viewTitle } = extHost.menuContributions;
                  return resolveContributedMenuActions(
                    viewTitle.filter((item) => item.group === "navigation"),
                    commands,
                    (when) => extHost.evaluateWhen(when, { view: view.id }),
                    (command) => void extHost.executeCommand(command),
                  )
                    .filter((action) => action.enabled !== false)
                    .map((action) => ({
                      id: action.id,
                      title: action.title,
                      icon: action.icon,
                      run: () => action.run(),
                    }));
                },
                component,
              });
            }
          }
        });
      }
      previousScope?.stop();
    },
    { immediate: true },
  );
}

export function watchExtHostKeybindings(
  extHost: ExtensionHostClientService,
  keybindingsService: UiKeybindingsService | undefined,
): void {
  if (keybindingsService) {
    let extKeybindingsScope: EffectScope | undefined;
    onScopeDispose(() => extKeybindingsScope?.stop());
    watch(
      () => extHost.menuContributions.keybindings,
      (bindings) => {
        extKeybindingsScope?.stop();
        extKeybindingsScope = effectScope();
        if (!bindings.length) return;
        extKeybindingsScope.run(() => {
          for (const kb of bindings) {
            keybindingsService.use({
              key: kb.key,
              mac: kb.mac,
              linux: kb.linux,
              win: kb.win,
              when: () => {
                const active = typeof document !== "undefined" ? document.activeElement : null;
                const inInput =
                  active instanceof HTMLElement &&
                  !!active.closest("input, textarea, [contenteditable='true']");
                return extHost.evaluateWhen(kb.when, { editorTextFocus: inInput });
              },
              run: () => void extHost.executeCommand(kb.command),
            });
          }
        });
      },
      { immediate: true },
    );
    return;
  }

  if (typeof window === "undefined") return;
  let pendingChord: ReturnType<typeof parseKeybinding>[number] | undefined;
  let chordTimer: ReturnType<typeof setTimeout> | undefined;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    const bindings = extHost.menuContributions.keybindings;
    if (!bindings.length) return;
    const target = event.target as HTMLElement | null;
    const inInput = !!target?.closest("input, textarea, [contenteditable='true']");
    const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
    const isFunctionKey = /^F\d+$/i.test(event.key);
    if (inInput && !hasModifier && !isFunctionKey && !pendingChord) return;

    const parsed = bindings.map((kb) => ({
      kb,
      chords: parseKeybinding(platformKeybinding(kb)),
    }));

    if (pendingChord) {
      const first = pendingChord;
      pendingChord = undefined;
      if (chordTimer) clearTimeout(chordTimer);
      for (const { kb, chords } of parsed) {
        if (
          chords.length === 2 &&
          chords[0]!.key === first.key &&
          chords[0]!.ctrl === first.ctrl &&
          chords[0]!.shift === first.shift &&
          chords[0]!.alt === first.alt &&
          chords[0]!.meta === first.meta &&
          matchesKeyChord(event, chords[1]!) &&
          extHost.evaluateWhen(kb.when, { editorTextFocus: inInput })
        ) {
          event.preventDefault();
          void extHost.executeCommand(kb.command);
          return;
        }
      }
    }

    for (const { kb, chords } of parsed) {
      if (
        chords.length === 2 &&
        matchesKeyChord(event, chords[0]!) &&
        extHost.evaluateWhen(kb.when, { editorTextFocus: inInput })
      ) {
        pendingChord = chords[0];
        if (chordTimer) clearTimeout(chordTimer);
        chordTimer = setTimeout(() => {
          pendingChord = undefined;
        }, 1500);
        event.preventDefault();
        return;
      }
      if (
        chords.length === 1 &&
        matchesKeyChord(event, chords[0]!) &&
        extHost.evaluateWhen(kb.when, { editorTextFocus: inInput })
      ) {
        event.preventDefault();
        void extHost.executeCommand(kb.command);
        return;
      }
    }
  };
  window.addEventListener("keydown", onKeyDown);
  onScopeDispose(() => {
    if (chordTimer) clearTimeout(chordTimer);
    window.removeEventListener("keydown", onKeyDown);
  });
}

export function buildExtHostExplorerMenu(
  extHost: ExtensionHostClientService,
  context: Parameters<Parameters<UiExplorerService["fileMenu"]["use"]>[0]>[0],
  groups: ReturnType<Parameters<UiExplorerService["fileMenu"]["use"]>[0]>,
  toUri: (path: FsPath) => Uri = fsPathToUri,
) {
  const contributions = extHost.menuContributions;
  if (!contributions.explorerContext.length || !context.target) return groups;
  const { path, isDirectory } = context.target;
  const filename = path.basename;
  const dot = filename.lastIndexOf(".");
  const extname = !isDirectory && dot > 0 ? filename.slice(dot) : "";
  const uri = toUri(path);
  const menuGroups = resolveContributedMenuGroups(
    contributions.explorerContext,
    contributions,
    (when) =>
      extHost.evaluateWhen(when, {
        explorerViewletVisible: true,
        explorerResourceIsFolder: isDirectory,
        resourceScheme: uri.scheme,
        resourceFilename: filename,
        resourceExtname: extname,
      }),
    (command) => void extHost.executeCommand("__explorer.executeCommand", command, uri.toJSON()),
  );
  return appendContributedMenuGroups(groups, "ext-explorer", menuGroups);
}

function resolveScmMenuContext(extHost: ExtensionHostClientService, context: ScmMenuContext) {
  const source = extHost.scmProviders.get(String(context.provider.handle));
  const owner = source === context.provider ? source : undefined;
  const run = (command: string, ...fallbackArgs: unknown[]) => {
    const target = context.resource ?? context.group ?? context.provider;
    if (owner && typeof target === "object") owner.runMenu(command, target);
    else void extHost.executeCommand(command, ...fallbackArgs);
  };
  const resourceUri =
    context.resource === undefined
      ? undefined
      : typeof context.resource === "string"
        ? parseWorkspaceUri(context.resource)
        : context.resource.resourceUri;
  const filename = resourceUri ? uriBasename(resourceUri) : "";
  const dot = filename.lastIndexOf(".");
  const extname = dot > 0 ? filename.slice(dot) : "";
  const overrides = {
    scmProvider: owner?.id ?? String(context.provider.handle),
    scmProviderContext: owner?.contextValue,
    scmProviderRootUri: owner?.rootUri ? Uri.revive(owner.rootUri).toString() : undefined,
    scmProviderHasRootUri: !!owner?.rootUri,
    scmResourceState:
      typeof context.resource === "object" ? context.resource.contextValue : undefined,
    scmResourceGroup: context.group ? context.groupId : undefined,
    resourceScheme: resourceUri?.scheme,
    resourceFilename: resourceUri ? filename : undefined,
    resourceExtname: resourceUri ? extname : undefined,
  };
  return { run, overrides, resourceUri };
}

export function buildExtHostScmMenu(
  extHost: ExtensionHostClientService,
  context: ScmMenuContext,
  groups: ReturnType<Parameters<UiScmService["menu"]["use"]>[0]>,
) {
  const contributions = extHost.menuContributions;
  const { run, overrides, resourceUri } = resolveScmMenuContext(extHost, context);
  if (context.resource !== undefined) {
    const menuGroups = resolveContributedMenuGroups(
      contributions.scmResourceStateContext,
      contributions,
      (when) => extHost.evaluateWhen(when, overrides),
      (command) => run(command, resourceUri),
    );
    return appendContributedMenuGroups(groups, "ext-scm-resource", menuGroups);
  }
  if (context.group) {
    const menuGroups = resolveContributedMenuGroups(
      contributions.scmResourceGroupContext,
      contributions,
      (when) => extHost.evaluateWhen(when, overrides),
      (command) => run(command, context.group),
    );
    return appendContributedMenuGroups(groups, "ext-scm-group", menuGroups);
  }
  const seenKeys = new Set<string>();
  const titleItems = contributions.scmTitle.filter(
    (item) => item.group !== "navigation" && item.group !== "inline",
  );
  const titleGroups = resolveContributedMenuGroups(
    titleItems,
    contributions,
    (when) => extHost.evaluateWhen(when, overrides),
    (command) => run(command),
    new Set(),
    seenKeys,
  );
  const sourceControlGroups = resolveContributedMenuGroups(
    contributions.scmSourceControl,
    contributions,
    (when) => extHost.evaluateWhen(when, overrides),
    (command) => run(command),
    new Set(),
    seenKeys,
  );
  const withTitle = appendContributedMenuGroups(groups, "ext-scm-title", titleGroups);
  return appendContributedMenuGroups(withTitle, "ext-scm-source-control", sourceControlGroups);
}

export function buildExtHostScmInlineActions(
  extHost: ExtensionHostClientService,
  context: ScmMenuContext,
) {
  const contributions = extHost.menuContributions;
  const { run, overrides, resourceUri } = resolveScmMenuContext(extHost, context);
  const rawItems =
    context.resource !== undefined
      ? contributions.scmResourceStateContext.filter((item) => item.group === "inline")
      : context.group
        ? contributions.scmResourceGroupContext.filter((item) => item.group === "inline")
        : contributions.scmTitle.filter(
            (item) => item.group === "inline" || item.group === "navigation",
          );
  if (!rawItems.length) return [];
  const actions = resolveContributedMenuActions(
    rawItems,
    contributions.commands,
    (when) => extHost.evaluateWhen(when, overrides),
    (command) => {
      if (context.resource !== undefined) run(command, resourceUri);
      else if (context.group) run(command, context.group);
      else run(command);
    },
  );
  const seen = new Set<string>();
  return actions
    .filter((action) => {
      if (seen.has(action.id)) return false;
      seen.add(action.id);
      return true;
    })
    .map((action) => ({
      id: action.id,
      label: action.title,
      icon: action.icon,
      disabled: action.enabled === false,
      run: action.run,
    }));
}

export function buildExtHostEditorTitleMenu(
  extHost: ExtensionHostClientService,
  tabs: UiTabsService,
  editor: UiEditorService,
  tabId: string,
  groups: ReturnType<Parameters<UiTabsService["menu"]["use"]>[0]>,
  toUri: (path: FsPath) => Uri = fsPathToUri,
) {
  const contributions = extHost.menuContributions;
  if (!contributions.editorTitleContext.length) return groups;
  const descriptor = tabs.get(tabId)?.descriptor;
  const document =
    descriptor instanceof FileEditorTabDescriptor ? editor.getDocumentById(descriptor.documentId) : undefined;
  const path = document?.path;
  const filename = path ? path.basename : "";
  const dot = filename.lastIndexOf(".");
  const extname = dot > 0 ? filename.slice(dot) : "";
  const uri = path ? toUri(path) : undefined;
  const menuGroups = resolveContributedMenuGroups(
    contributions.editorTitleContext,
    contributions,
    (when) =>
      extHost.evaluateWhen(when, {
        resourceScheme: uri?.scheme,
        resourceFilename: uri ? filename : undefined,
        resourceExtname: uri ? extname : undefined,
        resourceLangId: document?.language,
        editorLangId: document?.language,
      }),
    (command) => {
      if (uri) void extHost.executeCommand("__editor.executeCommand", command, uri.toJSON());
      else void extHost.executeCommand(command);
    },
  );
  return appendContributedMenuGroups(groups, "ext-editor-title", menuGroups);
}

export function buildExtHostEditorTitleActions(
  extHost: ExtensionHostClientService,
  editor: UiEditorService,
  descriptor: TabDescriptor | undefined,
  toUri: (path: FsPath) => Uri = fsPathToUri,
): ViewTitleAction[] {
  const { commands, editorTitle, editorContent } = extHost.menuContributions;
  if (!editorTitle.length && !editorContent.length) return [];
  const document =
    descriptor instanceof FileEditorTabDescriptor ? editor.getDocumentById(descriptor.documentId) : undefined;
  const path = document?.path;
  const filename = path ? path.basename : "";
  const dot = filename.lastIndexOf(".");
  const extname = dot > 0 ? filename.slice(dot) : "";
  const uri = path ? toUri(path) : undefined;
  return resolveContributedMenuActions(
    [...editorTitle.filter((item) => item.group === "navigation"), ...(document ? editorContent : [])],
    commands,
    (when) =>
      extHost.evaluateWhen(when, {
        resource: uri ? uri.toString() : undefined,
        resourceScheme: uri?.scheme,
        resourceFilename: uri ? filename : undefined,
        resourceExtname: uri ? extname : undefined,
        editorLangId: document?.language,
      }),
    (command) => {
      if (uri) void extHost.executeCommand("__editor.executeCommand", command, uri.toJSON());
      else void extHost.executeCommand(command);
    },
  );
}

export function watchExtHostStatusBarItems(
  extHost: ExtensionHostClientService,
  statusBar: UiStatusBarService,
): void {
  let statusBarScope: EffectScope | undefined;
  onScopeDispose(() => statusBarScope?.stop());
  watch(
    () => extHost.menuContributions.statusBarItems,
    (items) => {
      statusBarScope?.stop();
      statusBarScope = effectScope();
      if (!items.length) return;
      statusBarScope.run(() => {
        for (const entry of items) {
          const item = statusBar.useItem({
            id: `ext-static:${entry.id}`,
            alignment: entry.alignment,
            priority: entry.priority,
          });
          item.name = entry.name;
          item.text = entry.text;
          item.tooltip = entry.tooltip;
          item.command = entry.command;
          item.visible = true;
        }
      });
    },
    { immediate: true },
  );
}

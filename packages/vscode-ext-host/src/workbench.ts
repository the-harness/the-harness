import { defineComponent, effectScope, h, onScopeDispose, watch, type EffectScope } from "vue";
import { inject, optionalInject } from "@harness/di";
import { UiQuickAccessService } from "@harness/ui-quick-access";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiNotificationService } from "@harness/ui-notifications";
import { FileEditorTabDescriptor, UiEditorService } from "@harness/ui-editor";
import { UiScmService } from "@harness/ui-scm";
import { AppearanceSettingsSlot } from "@harness/ui-settings";
import { UiStatusBarService } from "@harness/ui-status-bar";
import {
  ChatInputNotificationSlot,
  StatusBarSlot,
  ViewProgressSlot,
  UiTabsService,
  UiWorkbenchService,
} from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { WebviewPanelView, WebviewTabDescriptor } from "@harness/ui-webview";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import { activeContributions } from "@harness/vscode-contributions/contribution-state";
import { Uri } from "@harness/vscode-types";
import { ExtensionHostClientService } from "./client.ts";
import {
  formatKeybinding,
  matchesKeyChord,
  parseKeybinding,
  platformKeybinding,
} from "./keybindings.ts";
import { appendContributedMenuGroups, resolveContributedMenuActions, resolveContributedMenuItems } from "./menus.ts";
import ChatInputNotifications from "./components/ChatInputNotifications.vue";
import ChatStatusItems from "./components/ChatStatusItems.vue";
import ExtensionCommentsPanel from "./components/ExtensionCommentsPanel.vue";
import ExtensionAppearanceSettings from "./components/ExtensionAppearanceSettings.vue";
import ExtensionProgressOverlay from "./components/ExtensionProgressOverlay.vue";
import ExtensionViewContainerPanel from "./components/ExtensionViewContainerPanel.vue";
import ExtensionViewProgress from "./components/ExtensionViewProgress.vue";
import { useLegacySecretMigration } from "./legacy-secret-migration.ts";
import { useEditorContextMenus } from "./editor-context-menus.ts";

export function useExtHostWorkbench(): void {
  const workbench = inject(UiWorkbenchService);
  const extHost = inject(ExtensionHostClientService);
  const breakpoints = inject(UiBreakpointsService);
  watch(
    activeContributions,
    () => {
      breakpoints.setSupportedLanguages([...(activeContributions.value?.breakpointLanguages ?? [])]);
    },
    { immediate: true },
  );
  const workspaces = inject(UiWorkspaceService);
  const scm = inject(UiScmService);
  const editor = inject(UiEditorService);
  const statusBar = inject(UiStatusBarService);
  const notifications = inject(UiNotificationService);
  const keybindingsService = optionalInject(UiKeybindingsService);
  useLegacySecretMigration();
  AppearanceSettingsSlot.use(ExtensionAppearanceSettings);
  StatusBarSlot.use(ExtensionProgressOverlay);
  ViewProgressSlot.use(ExtensionViewProgress);
  ChatInputNotificationSlot.use(ChatInputNotifications);
  ChatInputNotificationSlot.use(ChatStatusItems);
  const tabs = inject(UiTabsService);
  tabs.useRenderer({
    descriptor: WebviewTabDescriptor,
    component: WebviewPanelView,
    icon: "i-codicon-preview",
  });
  workbench.use({
    id: "harness.ext-host",
    panels: [
      {
        id: "ext-comments",
        title: "Comments",
        icon: "i-codicon-comment-discussion",
        component: ExtensionCommentsPanel,
        location: "right",
        presentation: "view",
      },
    ],
  });
  optionalInject(UiQuickAccessService)?.use(() => {
    const { commands, commandPalette, keybindings, walkthroughs } = extHost.menuContributions;
    const shortcutByCommand = new Map<string, string>();
    for (const kb of keybindings) {
      if (!shortcutByCommand.has(kb.command)) {
        shortcutByCommand.set(kb.command, formatKeybinding(platformKeybinding(kb)));
      }
    }
    const paletteByCommand = new Map<string, typeof commandPalette[number][]>();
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
        notifications.notify(`${wt.title}${wt.description ? ` — ${wt.description}` : ""}${steps ? `\n${steps}` : ""}`);
      },
    }));
    return [...commandActions, ...walkthroughActions];
  });
  let containerScope: EffectScope | undefined;
  onScopeDispose(() => containerScope?.stop());
  watch(
    () => extHost.viewContainers,
    (containers) => {
      containerScope?.stop();
      containerScope = effectScope();
      if (!containers.length) return;
      containerScope.run(() => {
        workbench.use({
          id: "harness.ext-host.views",
          panels: containers.map((container) => ({
            id: `ext-view-container:${container.id}`,
            title: container.title,
            icon: container.icon,
            component: defineComponent({
              name: `ExtViewContainer_${container.id}`,
              setup: () => () => h(ExtensionViewContainerPanel, { containerId: container.id }),
            }),
            location: container.location,
            presentation: "view",
          })),
        });
      });
    },
    { immediate: true },
  );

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
  } else if (typeof window !== "undefined") {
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

  workspaces.fileMenu.use((context, next) => {
    const groups = next();
    const contributions = extHost.menuContributions;
    if (!contributions.explorerContext.length || !context.target) return groups;
    const { root, relativePath, isDirectory } = context.target;
    const fullPath = relativePath ? `${root.replace(/\/+$/, "")}/${relativePath}` : root;
    const filename = fullPath.split("/").pop() ?? "";
    const dot = filename.lastIndexOf(".");
    const extname = !isDirectory && dot > 0 ? filename.slice(dot) : "";
    const uri = Uri.file(fullPath);
    const items = resolveContributedMenuItems(
      contributions.explorerContext,
      contributions,
      (when) =>
        extHost.evaluateWhen(when, {
          explorerViewletVisible: true,
          explorerResourceIsFolder: isDirectory,
          resourceScheme: "file",
          resourceFilename: filename,
          resourceExtname: extname,
        }),
      (command) => void extHost.executeCommand("__explorer.executeCommand", command, uri.toJSON()),
    );
    return appendContributedMenuGroups(groups, "ext-explorer", items);
  });

  scm.menu.use((context, next) => {
    const groups = next();
    const contributions = extHost.menuContributions;
    const source = extHost.scmProviders.get(String(context.provider.handle));
    const owner = source === context.provider ? source : undefined;
    const run = (command: string, ...fallbackArgs: unknown[]) => {
      const target = context.resource ?? context.group ?? context.provider;
      if (owner && typeof target === "object") owner.runMenu(command, target);
      else void extHost.executeCommand(command, ...fallbackArgs);
    };
    const overrides = {
      scmProvider: owner?.id ?? String(context.provider.handle),
      scmProviderContext: owner?.contextValue,
      scmResourceState: typeof context.resource === "object" ? context.resource.contextValue : undefined,
      scmResourceGroup: context.group ? context.groupId : undefined,
    };
    if (context.resource !== undefined) {
      const arg = typeof context.resource === "string" ? Uri.file(context.resource) : context.resource.resourceUri;
      const items = resolveContributedMenuItems(
        contributions.scmResourceStateContext,
        contributions,
        (when) => extHost.evaluateWhen(when, overrides),
        (command) => run(command, arg),
      );
      return appendContributedMenuGroups(groups, "ext-scm-resource", items);
    }
    if (context.group) {
      const items = resolveContributedMenuItems(
        contributions.scmResourceGroupContext,
        contributions,
        (when) => extHost.evaluateWhen(when, overrides),
        (command) => run(command, context.group),
      );
      return appendContributedMenuGroups(groups, "ext-scm-group", items);
    }
    const items = resolveContributedMenuItems(
      contributions.scmTitle,
      contributions,
      (when) => extHost.evaluateWhen(when, overrides),
      (command) => run(command),
    );
    return appendContributedMenuGroups(groups, "ext-scm-title", items);
  });

  tabs.menu.use((context, next) => {
    const groups = next();
    const contributions = extHost.menuContributions;
    if (!contributions.editorTitleContext.length) return groups;
    const descriptor = tabs.get(context.tabId)?.descriptor as
      | { readonly root?: string; readonly relativePath?: string }
      | undefined;
    const fullPath =
      descriptor?.root && descriptor?.relativePath
        ? `${descriptor.root.replace(/\/+$/, "")}/${descriptor.relativePath}`
        : undefined;
    const filename = fullPath?.split("/").pop() ?? "";
    const dot = filename.lastIndexOf(".");
    const extname = dot > 0 ? filename.slice(dot) : "";
    const uri = fullPath ? Uri.file(fullPath) : undefined;
    const items = resolveContributedMenuItems(
      contributions.editorTitleContext,
      contributions,
      (when) =>
        extHost.evaluateWhen(when, {
          resourceScheme: uri ? "file" : undefined,
          resourceFilename: uri ? filename : undefined,
          resourceExtname: uri ? extname : undefined,
        }),
      (command) => void extHost.executeCommand(command, ...(uri ? [uri] : [])),
    );
    return appendContributedMenuGroups(groups, "ext-editor-title", items);
  });

  workbench.registerEditorTitleActions((descriptor) => {
    const { commands, editorTitle, editorContent } = extHost.menuContributions;
    if (!editorTitle.length && !editorContent.length) return [];
    const document = descriptor instanceof FileEditorTabDescriptor
      ? editor.getDocumentById(descriptor.documentId) : undefined;
    const fullPath = document?.path;
    const filename = fullPath?.split("/").pop() ?? "";
    const dot = filename.lastIndexOf(".");
    const extname = dot > 0 ? filename.slice(dot) : "";
    const uri = fullPath ? Uri.file(fullPath) : undefined;
    return resolveContributedMenuActions(
      [...editorTitle.filter((item) => item.group === "navigation"), ...(document ? editorContent : [])],
      commands,
      (when) =>
        extHost.evaluateWhen(when, {
          resourceScheme: uri ? "file" : undefined,
          resourceFilename: uri ? filename : undefined,
          resourceExtname: uri ? extname : undefined,
          editorLangId: document?.language,
        }),
      (command) => {
        if (uri) void extHost.executeCommand("__editor.executeCommand", command, uri.toJSON());
        else void extHost.executeCommand(command);
      },
    );
  });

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

  useEditorContextMenus(extHost);
}

export { default as ExtensionTreeViewsPanel } from "./components/ExtensionTreeViewsPanel.vue";

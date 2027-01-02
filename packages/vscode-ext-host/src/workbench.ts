import { MenuAction } from "@harness/ui-menu";
import { onScopeDispose, watch } from "vue";
import { VscodeConfigService } from "@harness/vscode-config";
import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { FsPath } from "@harness/fs";
import { RpcClientService } from "@harness/rpc";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import { UiCommandsService } from "@harness/ui-commands";
import { UiEditorService, openFileEditorTab } from "@harness/ui-editor";
import { UiExplorerService } from "@harness/ui-explorer";
import { UiFileDecorationsService } from "@harness/ui-file-decorations";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiQuickAccessService } from "@harness/ui-quick-access";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiScmService } from "@harness/ui-scm";
import { AppearanceSettingsSlot } from "@harness/ui-settings";
import { StatusBarSlot, UiStatusBarService } from "@harness/ui-status-bar";
import { UiStorageService } from "@harness/ui-storage";
import { WebviewPanelView, WebviewTabDescriptor } from "@harness/ui-webview";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { ViewProgressSlot } from "@harness/ui-components-view";
import { UiPanelService } from "@harness/ui-panel";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import {
  fsPathToUri,
  VscodeWorkspaceCompatService,
  type Uri,
} from "@harness/vscode-workspace-compat";
import { ExtensionHostClientService } from "./client.ts";
import ChatInputNotifications from "./components/ChatInputNotifications.vue";
import ChatStatusItems from "./components/ChatStatusItems.vue";
import ExtensionAppearanceSettings from "./components/ExtensionAppearanceSettings.vue";
import ExtensionCommentsPanel from "./components/ExtensionCommentsPanel.vue";
import ExtensionProgressOverlay from "./components/ExtensionProgressOverlay.vue";
import ExtensionViewProgress from "./components/ExtensionViewProgress.vue";
import { mountEditorContextMenus } from "./editor-context-menus.ts";
import {
  matchCustomEditors,
  resolveDefaultCustomEditor,
} from "./custom-editor-contributions.ts";
import { createLegacySecretMigrationRunner } from "./legacy-secret-migration.ts";
import {
  buildExtHostEditorTitleActions,
  buildExtHostEditorTitleMenu,
  buildExtHostExplorerMenu,
  buildExtHostQuickAccessItems,
  buildExtHostScmInlineActions,
  buildExtHostScmMenu,
  watchExtHostKeybindings,
  watchExtHostStatusBarItems,
  watchExtHostViewContainers,
} from "./workbench-actions.ts";

export const useExtHostBreakpointLanguages = defineSetup(() => {
  const breakpoints = inject(UiBreakpointsService);
  const extHost = inject(ExtensionHostClientService);
  watch(
    () => extHost.activeContributions,
    (contributions) => {
      breakpoints.setSupportedLanguages([...(contributions?.breakpointLanguages ?? [])]);
    },
    { immediate: true },
  );
});

export const useExtHostLegacySecretMigration = defineSetup(() => {
  const run = createLegacySecretMigrationRunner(
    inject(UiStorageService),
    inject(RpcClientService),
    inject(UiQuickInputService),
    inject(UiNotificationService),
  );
  inject(UiCommandsService).useCommand("extensions.migrateLegacySecrets", run, {
    title: "Migrate legacy credentials",
    category: "Extensions",
  });
});

export function getContributedIconThemes(
  extHost: ExtensionHostClientService | undefined,
  extensionId?: string,
) {
  const themes = extHost?.activeContributions?.availableIconThemes ?? [];
  if (!extensionId) return themes;
  const target = extensionId.toLowerCase();
  return themes.filter((theme) => theme.extensionId.toLowerCase() === target);
}

export function useSelectIconTheme(): (extensionId?: string) => Promise<void> {
  const config = optionalInject(VscodeConfigService);
  const quickInput = optionalInject(UiQuickInputService);
  const extHost = optionalInject(ExtensionHostClientService);
  return async (extensionId?: string) => {
    if (!config) return;
    const themes = getContributedIconThemes(extHost, extensionId);
    if (extensionId) {
      if (!themes.length) return;
      if (themes.length === 1) {
        config.set("workbench.iconTheme", themes[0]!.id);
        return;
      }
    }
    if (!quickInput) {
      if (themes.length) config.set("workbench.iconTheme", themes[0]!.id);
      return;
    }
    const current = config.get<string>("workbench.iconTheme", "") ?? "";
    const items = [
      ...(extensionId
        ? []
        : [{ id: "", label: "None", description: !current ? "Active" : "Default built-in icons" }]),
      ...themes.map((theme) => ({
        id: theme.id,
        label: theme.label,
        description: theme.id === current ? "Active" : theme.id,
      })),
    ];
    const picked = await quickInput.showQuickPick(items, {
      title: "Select File Icon Theme",
      placeHolder: "Choose a file icon theme",
    });
    if (picked) {
      config.set("workbench.iconTheme", picked.id);
    }
  };
}

export const useExtHostAppearanceSettingsSlot = defineSetup(() => {
  AppearanceSettingsSlot.use(ExtensionAppearanceSettings);
  const commands = optionalInject(UiCommandsService);
  const selectIconTheme = useSelectIconTheme();
  commands?.useCommand(
    "workbench.action.selectIconTheme",
    (extensionId?: unknown) =>
      selectIconTheme(typeof extensionId === "string" ? extensionId : undefined),
    {
      title: "File Icon Theme",
      category: "Preferences",
    },
  );
});

export const useExtHostProgressOverlaySlot = defineSetup(() => {
  StatusBarSlot.use(ExtensionProgressOverlay);
});

export const useExtHostViewProgressSlot = defineSetup(() => {
  ViewProgressSlot.use(ExtensionViewProgress);
});

export const useExtHostChatInputNotificationsSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(ChatInputNotifications);
});

export const useExtHostChatStatusItemsSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(ChatStatusItems);
});

export const useExtHostWebviewTabRenderer = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: WebviewTabDescriptor,
    component: WebviewPanelView,
    icon: "i-codicon-preview",
  });
});

export const useExtHostCustomEditors = defineSetup(() => {
  const extHost = inject(ExtensionHostClientService);
  const editor = inject(UiEditorService);
  const tabs = inject(UiTabsService);
  const config = optionalInject(VscodeConfigService);
  const workspaceManager = optionalInject(UiWorkspaceManagerService);
  const quickInput = optionalInject(UiQuickInputService);
  const toUri = useToResourceUri();

  const stopOpener = editor.registerFileOpener(async (targetTabs, input, options) => {
    if (!extHost.active.value) return undefined;
    const associations = config?.get<Record<string, string>>("workbench.editorAssociations");
    const match = resolveDefaultCustomEditor(extHost.customEditors, input.path, associations);
    if (!match) return undefined;
    const groupIndex = options?.groupId
      ? targetTabs.groups.value.findIndex((g) => g.id === options.groupId)
      : -1;
    const viewColumn = options?.split ? -2 : groupIndex >= 0 ? groupIndex + 1 : undefined;
    return await extHost.openCustomEditor(match.viewType, toUri(input.path), {
      viewColumn,
      preserveFocus: options?.preserveFocus,
    });
  });
  onScopeDispose(stopOpener);

  if (workspaceManager && quickInput) {
    workspaceManager.hooks.setup.use(({ scope }, next) => {
      scope.setup(() => {
        const explorer = optionalInject(UiExplorerService);
        if (!explorer) return;
        explorer.fileMenu.use((context, nextMenu) => {
          const groups = nextMenu();
          const target = context.target;
          if (!target || target.isDirectory) return groups;
          const matching = matchCustomEditors(extHost.customEditors, target.path);
          if (!matching.length) return groups;
          return {
            ...groups,
            open: [
              ...(groups.open ?? []),
              MenuAction.create({
                id: "open-with",
                label: "Open With…",
                run: async () => {
                  const picked = await quickInput.showQuickPick(
                    [
                      ...matching.map((item) => ({
                        id: item.viewType,
                        label: item.displayName,
                        description: item.viewType,
                      })),
                      {
                        id: "default",
                        label: "Text Editor",
                        description: "Built-in text editor",
                      },
                    ],
                    { title: `Select editor for '${target.path.basename}'` },
                  );
                  if (!picked) return;
                  if (picked.id === "default") {
                    await openFileEditorTab(tabs, editor, {
                      path: target.path,
                      preview: false,
                      defaultEditor: true,
                    });
                  } else {
                    await extHost.openCustomEditor(picked.id, toUri(target.path));
                  }
                },
              }),
            ],
          };
        });
      });
      next();
    });
  }
});

export const useExtHostCommentsPanel = defineSetup(() => {
  inject(UiSecondarySidebarService).usePanel({
    id: "ext-comments",
    title: "Comments",
    icon: "i-codicon-comment-discussion",
    component: ExtensionCommentsPanel,
  });
});

export const useExtHostQuickAccess = defineSetup(() => {
  const quickAccess = optionalInject(UiQuickAccessService);
  if (!quickAccess) return;
  const extHost = inject(ExtensionHostClientService);
  const notifications = inject(UiNotificationService);
  quickAccess.use(() => buildExtHostQuickAccessItems(extHost, notifications));
});

export const useExtHostViewContainers = defineSetup(() => {
  watchExtHostViewContainers(
    inject(ExtensionHostClientService),
    inject(UiSecondarySidebarService),
    inject(UiPanelService),
    inject(UiNotificationService),
  );
});

export const useExtHostKeybindings = defineSetup(() => {
  watchExtHostKeybindings(inject(ExtensionHostClientService), optionalInject(UiKeybindingsService));
});

export const useExtHostFileDecorations = defineSetup(() => {
  const host = inject(ExtensionHostClientService);
  const config = inject(VscodeConfigService);
  inject(UiFileDecorationsService).use((resource, directory, view) => {
    const value = host.readFileDecoration(resource, directory);
    if (!value) return;
    const section = view === "tab" ? "workbench.editor.decorations" : "explorer.decorations";
    const colorId = typeof value.color === "string" ? value.color : value.color?.id;
    const color = colorId
      ? `var(--vscode-${colorId.replaceAll(".", "-")}, var(--modified))`
      : undefined;
    return {
      badgeColor: color,
      badge: config.get(`${section}.badges`, true) ? value.badge : undefined,
      color: config.get(`${section}.colors`, true) ? color : undefined,
      tooltip: value.tooltip,
    };
  });
});

function useToResourceUri(): (path: FsPath) => Uri {
  const workspaceCompat = optionalInject(VscodeWorkspaceCompatService);
  return workspaceCompat ? (path) => workspaceCompat.toUri(path) : fsPathToUri;
}

export const useExtHostExplorerContextMenu = defineSetup(() => {
  const extHost = inject(ExtensionHostClientService);
  const workspaceManager = inject(UiWorkspaceManagerService);
  const toUri = useToResourceUri();
  workspaceManager.hooks.setup.use(({ scope }, next) => {
    scope.setup(() => {
      const explorer = optionalInject(UiExplorerService);
      if (!explorer) return;
      explorer.fileMenu.use((context, next) =>
        buildExtHostExplorerMenu(extHost, context, next(), toUri),
      );
      explorer.hooks.fileOperation.use((event) => extHost.emitFileOperation(event));
    });
    next();
  });
});

export const useExtHostScmContextMenu = defineSetup(() => {
  const extHost = inject(ExtensionHostClientService);
  const workspaceManager = inject(UiWorkspaceManagerService);
  workspaceManager.hooks.setup.use(({ scope }, next) => {
    scope.setup(() => {
      const scm = optionalInject(UiScmService);
      if (!scm) return;
      scm.registerProviderSource(() => extHost.getScmProviders());
      scm.menu.use((context, next) => buildExtHostScmMenu(extHost, context, next()));
      scm.registerInlineActionsProvider((context) =>
        buildExtHostScmInlineActions(extHost, context),
      );
    });
    next();
  });
});

export const useExtHostEditorTitleContextMenu = defineSetup(() => {
  const extHost = inject(ExtensionHostClientService);
  const tabs = inject(UiTabsService);
  const editor = inject(UiEditorService);
  const toUri = useToResourceUri();
  tabs.menu.use((context, next) =>
    buildExtHostEditorTitleMenu(extHost, tabs, editor, context.tabId, next(), toUri),
  );
});

export const useExtHostEditorTitleActions = defineSetup(() => {
  const extHost = inject(ExtensionHostClientService);
  const editor = inject(UiEditorService);
  const toUri = useToResourceUri();
  inject(UiTabsService).hooks.titleActions.use((descriptor, next) => [
    ...next(),
    ...buildExtHostEditorTitleActions(extHost, editor, descriptor, toUri),
  ]);
});

export const useExtHostStatusBarItems = defineSetup(() => {
  watchExtHostStatusBarItems(inject(ExtensionHostClientService), inject(UiStatusBarService));
});

export const useExtHostEditorContextMenus = defineSetup(() => {
  mountEditorContextMenus(
    inject(ExtensionHostClientService),
    inject(VscodeWorkspaceCompatService),
  );
});

export const useExtHostContributions = defineSetup(() => {
  const fileIcons = inject(UiFileIconsService);
  const theme = inject(UiThemeService);
  const editor = inject(UiEditorService);
  const extHost = inject(ExtensionHostClientService);
  fileIcons.use((path, options) => extHost.activeContributions?.getFileIconClass(path, options));
  editor.registerLanguageResolver((path, firstLine) =>
    extHost.activeContributions?.getLanguageId(path, firstLine),
  );
  watch(
    () => extHost.activeContributions,
    (contributions) => {
      theme.setName(contributions?.themeName);
      editor.refreshLanguages();
    },
    { immediate: true },
  );
});

export { default as ExtensionTreeViewsPanel } from "./components/ExtensionTreeViewsPanel.vue";

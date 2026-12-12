import { watch } from "vue";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import { UiCommandsService } from "@harness/ui-commands";
import { UiEditorService } from "@harness/ui-editor";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiQuickAccessService } from "@harness/ui-quick-access";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiScmService } from "@harness/ui-scm";
import { AppearanceSettingsSlot } from "@harness/ui-settings";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiStorageService } from "@harness/ui-storage";
import { WebviewPanelView, WebviewTabDescriptor } from "@harness/ui-webview";
import {
  ChatInputNotificationSlot,
  StatusBarSlot,
  UiTabsService,
  UiWorkbenchService,
  ViewProgressSlot,
} from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { activeContributions } from "@harness/vscode-contributions/contribution-state";
import { ExtensionHostClientService } from "./client.ts";
import ChatInputNotifications from "./components/ChatInputNotifications.vue";
import ChatStatusItems from "./components/ChatStatusItems.vue";
import ExtensionAppearanceSettings from "./components/ExtensionAppearanceSettings.vue";
import ExtensionCommentsPanel from "./components/ExtensionCommentsPanel.vue";
import ExtensionProgressOverlay from "./components/ExtensionProgressOverlay.vue";
import ExtensionViewProgress from "./components/ExtensionViewProgress.vue";
import { mountEditorContextMenus } from "./editor-context-menus.ts";
import { createLegacySecretMigrationRunner } from "./legacy-secret-migration.ts";
import {
  buildExtHostEditorTitleActions,
  buildExtHostEditorTitleMenu,
  buildExtHostExplorerMenu,
  buildExtHostQuickAccessItems,
  buildExtHostScmMenu,
  watchExtHostKeybindings,
  watchExtHostStatusBarItems,
  watchExtHostViewContainers,
} from "./workbench-actions.ts";

export const useExtHostBreakpointLanguages = defineSetup(() => {
  const breakpoints = inject(UiBreakpointsService);
  watch(
    activeContributions,
    () => {
      breakpoints.setSupportedLanguages([...(activeContributions.value?.breakpointLanguages ?? [])]);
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

export const useExtHostAppearanceSettingsSlot = defineSetup(() => {
  AppearanceSettingsSlot.use(ExtensionAppearanceSettings);
});

export const useExtHostProgressOverlaySlot = defineSetup(() => {
  StatusBarSlot.use(ExtensionProgressOverlay);
});

export const useExtHostViewProgressSlot = defineSetup(() => {
  ViewProgressSlot.use(ExtensionViewProgress);
});

export const useExtHostChatInputNotificationsSlot = defineSetup(() => {
  ChatInputNotificationSlot.use(ChatInputNotifications);
});

export const useExtHostChatStatusItemsSlot = defineSetup(() => {
  ChatInputNotificationSlot.use(ChatStatusItems);
});

export const useExtHostWebviewTabRenderer = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: WebviewTabDescriptor,
    component: WebviewPanelView,
    icon: "i-codicon-preview",
  });
});

export const useExtHostCommentsPanel = defineSetup(() => {
  inject(UiWorkbenchService).use({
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
});

export const useExtHostQuickAccess = defineSetup(() => {
  const quickAccess = optionalInject(UiQuickAccessService);
  if (!quickAccess) return;
  const extHost = inject(ExtensionHostClientService);
  const notifications = inject(UiNotificationService);
  quickAccess.use(() => buildExtHostQuickAccessItems(extHost, notifications));
});

export const useExtHostViewContainers = defineSetup(() => {
  watchExtHostViewContainers(inject(ExtensionHostClientService), inject(UiWorkbenchService));
});

export const useExtHostKeybindings = defineSetup(() => {
  watchExtHostKeybindings(
    inject(ExtensionHostClientService),
    optionalInject(UiKeybindingsService),
  );
});

export const useExtHostExplorerContextMenu = defineSetup(() => {
  const extHost = inject(ExtensionHostClientService);
  inject(UiWorkspaceService).fileMenu.use((context, next) =>
    buildExtHostExplorerMenu(extHost, context, next()),
  );
});

export const useExtHostScmContextMenu = defineSetup(() => {
  const extHost = inject(ExtensionHostClientService);
  inject(UiScmService).menu.use((context, next) => buildExtHostScmMenu(extHost, context, next()));
});

export const useExtHostEditorTitleContextMenu = defineSetup(() => {
  const extHost = inject(ExtensionHostClientService);
  const tabs = inject(UiTabsService);
  const editor = inject(UiEditorService);
  tabs.menu.use((context, next) =>
    buildExtHostEditorTitleMenu(extHost, tabs, editor, context.tabId, next()),
  );
});

export const useExtHostEditorTitleActions = defineSetup(() => {
  const extHost = inject(ExtensionHostClientService);
  const editor = inject(UiEditorService);
  inject(UiWorkbenchService).registerEditorTitleActions((descriptor) =>
    buildExtHostEditorTitleActions(extHost, editor, descriptor),
  );
});

export const useExtHostStatusBarItems = defineSetup(() => {
  watchExtHostStatusBarItems(inject(ExtensionHostClientService), inject(UiStatusBarService));
});

export const useExtHostEditorContextMenus = defineSetup(() => {
  mountEditorContextMenus(inject(ExtensionHostClientService));
});

export { default as ExtensionTreeViewsPanel } from "./components/ExtensionTreeViewsPanel.vue";

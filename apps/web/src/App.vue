<script setup lang="ts">
import { onScopeDispose, watch, watchEffect } from "vue";
import { createDescriptor, Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { UiInteractionService } from "@harness/user-interaction/ui";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiCommandsService } from "@harness/ui-commands";
import { UiQuickAccessService } from "@harness/ui-quick-access";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { ConfigStages, createStorageConfigLayer, UiConfigService } from "@harness/ui-config";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiOutputService } from "@harness/ui-output";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiSessionPinService } from "@harness/session-pin/ui";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiStorageService } from "@harness/ui-storage";
import { UiTerminalService } from "@harness/terminal/ui";
import { UiWebviewService } from "@harness/ui-webview";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiSettingsService } from "@harness/ui-settings";
import { UiEditorService } from "@harness/ui-editor";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { UiScratchWorkspaceService } from "@harness/scratch-workspace/ui";
import { VscodeCommandsCompatService } from "@harness/vscode-commands-compat";
import { VscodeEnvCompatService } from "@harness/vscode-env-compat";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import {
  activeContributions,
  getContributedFileIconClass,
  getContributedLanguageId,
  getContributedThemeName,
} from "@harness/vscode-contributions/contribution-state";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { VscodeConfigService } from "@harness/vscode-config";
import { StateSyncClientService } from "@harness/state-sync";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import {
  useAcpAgentsSettingsPanel,
  useAcpModePickerSlot,
  useManageAcpAgentsCommand,
} from "@harness/configured-acp-agents/workbench";
import { usePiAiProviderEditor } from "@harness/pi-ai/workbench";
import { useModelPickerSlot } from "@harness/model-selection/workbench";
import { useDeepSeekProviderEditor } from "@harness/deepseek/workbench";
import { UiProviderManagerService } from "@harness/provider-manager/ui";
import { useManageProvidersCommand, useProviderManagerPanel } from "@harness/provider-manager/workbench";
import {
  useAgentPresetHeaderSelectorSlot,
  useAgentPresetLockedBadgeSlot,
} from "@harness/agent-preset/workbench";
import { usePiToolsWorkbench } from "@harness/pi-tools/workbench";
import {
  useChatPrimaryView,
  useChatSessionArchiveHook,
  useChatSessionOpenHook,
  useChatSessionOpenTabHook,
  useChatSessionRemoveHook,
  useChatSidechatCleanup,
  useChatSlashCommands,
  useChatStartupRestore,
  useChatTabRenderer,
  useChatTabTitleSync,
  useChatWelcomeView,
  useChatWorkspaceSync,
} from "@harness/ui-chat-workbench/workbench";
import { UiExtensionsService } from "@harness/ui-extensions";
import {
  useExtensionsPanel,
  useFolderExtensionInstallMenu,
  useFolderExtensionReloadMenu,
  useInstallExtensionFolderCommand,
  useExtensionDetailsTabRenderer,
  useShowExtensionsCommand,
} from "@harness/ui-extensions/workbench";
import { UiExtensionClient } from "@harness/extensions/ui";
import { useWebExtensions } from "@harness/extensions/workbench";
import { WebRemotePackageClient } from "@harness/remote-package-web";
import { hostApi } from "virtual:harness-host-api";
import {
  useInstallNpmExtensionCommand,
  useNpmExtensionCheckUpdatesMenuItem,
  useNpmExtensionInstallMenuItem,
  useNpmExtensionUpdateMenuItem,
} from "@harness/extensions-npm/workbench";
import {
  useBrowseKimiMarketplaceCommand,
  useInstallKimiPluginCommand,
  useKimiMarketplaceDetailsTab,
  useKimiMarketplacePanelSection,
  useKimiMarketplaceSettings,
  useKimiPluginDetailSection,
  useKimiPluginsInstallMenu,
} from "@harness/kimi-plugins/workbench";
import { useOutputPanel } from "@harness/ui-output/workbench";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import {
  useSessionArchiveManageMenu,
  useSessionArchiveSessionMenu,
  useSessionArchiveSettingsSection,
} from "@harness/session-archive/workbench";
import { UiSessionSearchService } from "@harness/session-search/ui";
import {
  useSessionSearchKeybindings,
  useSessionSearchPanel,
  useSessionSearchSettingsSection,
} from "@harness/session-search/workbench";
import { UiSessionForkService } from "@harness/session-fork/ui";
import {
  useSessionForkChatSetup,
  useSessionForkPromptMenu,
  useSessionForkTurnButton,
  useSessionForkTurnMenu,
} from "@harness/session-fork/workbench";
import { UiSidechatService } from "@harness/sidechat/ui";
import {
  useSidechatChatSetup,
  useSidechatPromptMenu,
  useSidechatSessionLabelHook,
  useSidechatSessionOpenHook,
  useSidechatSessionOpenTabHook,
  useSidechatTurnButton,
  useSidechatTurnMenu,
} from "@harness/sidechat/workbench";
import { UiSidechatFillService } from "@harness/ui-sidechat-fill";
import { useSidechatFillTurnButton } from "@harness/ui-sidechat-fill/workbench";
import {
  useSubagentInteractionNotifications,
  useSubagentMailMessageView,
  useSubagentSessionLabelHook,
} from "@harness/subagent/workbench";
import { UiCodexPlanService } from "@harness/codex-plan/ui";
import { useCodexPlanComposerSlot } from "@harness/codex-plan/workbench";
import { UiDshPlanService } from "@harness/dsh-plan/ui";
import { useDshPlanComposerSlot } from "@harness/dsh-plan/workbench";
import { UiKimiGoalService } from "@harness/kimi-goal/ui";
import { useKimiGoalComposerSlot } from "@harness/kimi-goal/workbench";
import { UiKimiPlanService } from "@harness/kimi-plan/ui";
import { useKimiPlanComposerSlot } from "@harness/kimi-plan/workbench";
import { UiKimiSwarmService } from "@harness/kimi-swarm/ui";
import {
  useKimiOpenTasksCommand,
  useKimiSwarmComposerSlot,
  useKimiSwarmToolCallSlot,
  useKimiTasksPanel,
  useKimiToggleSwarmCommand,
  useSubagentInspectorTab,
} from "@harness/kimi-swarm/workbench";
import { UiKimiTowerService } from "@harness/kimi-tower/ui";
import {
  useKimiToggleTowerCommand,
  useKimiTowerComposerSlot,
} from "@harness/kimi-tower/workbench";
import { UiMcpService } from "@harness/mcp/ui";
import {
  useManageMcpServersCommand,
  useMcpConversationsSetting,
  useMcpSettingsPanel,
  useMcpStatusBarItem,
  useRefreshMcpServersCommand,
} from "@harness/mcp/workbench";
import { UiScmService } from "@harness/ui-scm";
import { useScmChangesPanel, useScmStatusBar } from "@harness/ui-scm/workbench";
import { UiExplorerService } from "@harness/ui-explorer";
import {
  useAddRemoteWorkspaceCommand,
  useCreateWorkspaceCommand,
  useFilesPanel,
  useFilesRevealCommand,
  useSessionsPanelAddRemoteAction,
  useSessionsPanelCreateWorkspaceAction,
  useSessionsWorkbench,
  useWorkspacePrimaryView,
  useWorkspaceSecondarySidebar,
} from "@harness/ui-explorer/workbench";
import {
  useTerminalHeaderTitleSlot,
  useTerminalPanel,
} from "@harness/terminal/workbench";
import { WorkbenchShell } from "@harness/ui-workbench-shell";
import {
  useExtHostAppearanceSettingsSlot,
  useExtHostBreakpointLanguages,
  useExtHostChatInputNotificationsSlot,
  useExtHostChatStatusItemsSlot,
  useExtHostCommentsPanel,
  useExtHostEditorContextMenus,
  useExtHostEditorTitleActions,
  useExtHostEditorTitleContextMenu,
  useExtHostExplorerContextMenu,
  useExtHostKeybindings,
  useExtHostLegacySecretMigration,
  useExtHostProgressOverlaySlot,
  useExtHostQuickAccess,
  useExtHostScmContextMenu,
  useExtHostStatusBarItems,
  useExtHostViewContainers,
  useExtHostViewProgressSlot,
  useExtHostWebviewTabRenderer,
} from "@harness/vscode-ext-host/workbench";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { UiGatewayService } from "@harness/gateway/ui";
import {
  useSshGatewayRemover,
  useSshHarnessesSettingsSection,
  useSshPromptListener,
} from "@harness/harness-ssh/workbench";

const rootScope = Scope.createRoot({ id: "web" });
rootScope.provideAll([
  UiStorageService,
  UiNotificationService,
  UiTabsService,
  UiWorkbenchService,
  UiSettingsService,
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  createDescriptor(UiGatewayService, [UiMcpService, UiExtensionClient]),
  RpcClientService,
  StreamClientService,
  StateSyncClientService,
  UiSessionStatusService,
  UiInteractionService,
  UiSessionLauncherService,
  UiSessionsService,
  UiSessionPinService,
  UiSessionArchiveService,
  UiSessionSearchService,
  UiSessionForkService,
  UiSidechatService,
  UiSidechatFillService,
  UiCodexPlanService,
  UiDshPlanService,
  UiKimiGoalService,
  UiKimiPlanService,
  UiKimiSwarmService,
  UiKimiTowerService,
  UiMcpService,
  UiExtensionsService,
  UiExplorerService,
  UiAgentPresetService,
  UiProviderManagerService,
  UiModelSelectionService,
  UiChatManagerService,
  MarkdownHighlighterService,
  UiCommandsService,
  UiQuickAccessService,
  UiKeybindingsService,
  UiConfigService,
  VscodeConfigService,
  UiStatusBarService,
  UiQuickInputService,
  UiOutputService,
  UiEditorService,
  UiBreakpointsService,
  UiFilePickerService,
  UiWorkspaceService,
  UiScratchWorkspaceService,
  VscodeWorkspaceCompatService,
  VscodeLanguagesCompatService,
  VscodeWindowCompatService,
  VscodeCommandsCompatService,
  VscodeEnvCompatService,
  UiTerminalService,
  UiScmService,
  UiWebviewService,
  createDescriptor(WebRemotePackageClient, { hostApi }),
  UiExtensionClient,
  ExtensionHostClientService,
]);
provideScope(rootScope);
rootScope.setup(() => {
  rootScope
    .get(UiConfigService)
    .useLayer(
      createStorageConfigLayer(
        rootScope.get(UiStorageService),
        ["config", "workspace"],
        "core:ui-config-workspace",
      ),
      ConfigStages.Workspace,
    );
  useChatWelcomeView();
  useChatTabRenderer();
  useChatPrimaryView();
  useChatTabTitleSync();
  useChatStartupRestore();
  useChatWorkspaceSync();
  useChatSlashCommands();
  useChatSessionOpenTabHook();
  useChatSessionOpenHook();
  useChatSidechatCleanup();
  useChatSessionRemoveHook();
  useChatSessionArchiveHook();
  usePiToolsWorkbench();
  useAgentPresetHeaderSelectorSlot();
  useAgentPresetLockedBadgeSlot();
  useModelPickerSlot();
  useProviderManagerPanel();
  useDeepSeekProviderEditor();
  usePiAiProviderEditor();
  useManageProvidersCommand();
  useAcpModePickerSlot();
  useAcpAgentsSettingsPanel();
  useManageAcpAgentsCommand();
  useSessionsWorkbench();
  useSessionSearchSettingsSection();
  useSessionSearchKeybindings();
  useSessionSearchPanel();
  useSessionArchiveSettingsSection();
  useSessionArchiveManageMenu();
  useSessionArchiveSessionMenu();
  useSessionForkTurnButton();
  useSessionForkPromptMenu();
  useSessionForkTurnMenu();
  useSessionForkChatSetup();
  useSidechatTurnButton();
  useSidechatSessionLabelHook();
  useSidechatSessionOpenHook();
  useSidechatSessionOpenTabHook();
  useSidechatPromptMenu();
  useSidechatTurnMenu();
  useSidechatChatSetup();
  useSidechatFillTurnButton();
  useSubagentMailMessageView();
  useSubagentSessionLabelHook();
  useSubagentInteractionNotifications();
  useCodexPlanComposerSlot();
  useDshPlanComposerSlot();
  useKimiGoalComposerSlot();
  useKimiPlanComposerSlot();
  useSubagentInspectorTab();
  useKimiSwarmToolCallSlot();
  useKimiSwarmComposerSlot();
  useKimiTasksPanel();
  useKimiOpenTasksCommand();
  useKimiToggleSwarmCommand();
  useKimiTowerComposerSlot();
  useKimiToggleTowerCommand();
  useFilesRevealCommand();
  useWorkspaceSecondarySidebar();
  useWorkspacePrimaryView();
  useFilesPanel();
  useCreateWorkspaceCommand();
  useAddRemoteWorkspaceCommand();
  useSessionsPanelAddRemoteAction();
  useSessionsPanelCreateWorkspaceAction();
  rootScope.get(UiScratchWorkspaceService);
  useOutputPanel();
  useTerminalHeaderTitleSlot();
  useTerminalPanel();
  useScmStatusBar();
  useScmChangesPanel();
  useWebExtensions();
  const gateway = rootScope.get(UiGatewayService);
  const remoteExtensionScopes = new Map<string, Scope>();
  watch(
    () => gateway.harnesses.value.filter(
      (item) => item.harnessId !== gateway.defaultHarnessId.value && item.status === "connected",
    ),
    (items) => {
      const active = new Set(items.map((item) => item.harnessId));
      for (const [id, scope] of remoteExtensionScopes) {
        if (active.has(id)) continue;
        remoteExtensionScopes.delete(id);
        scope.dispose();
      }
      for (const { harnessId } of items) {
        if (remoteExtensionScopes.has(harnessId)) continue;
        const scope = gateway.scope(harnessId).createChild({ id: `remote-extensions:${harnessId}` });
        scope.provide(createDescriptor(WebRemotePackageClient, { hostApi, harnessId, hostScope: rootScope }));
        remoteExtensionScopes.set(harnessId, scope);
        scope.setup(() => useWebExtensions());
      }
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    for (const scope of remoteExtensionScopes.values()) scope.dispose();
    remoteExtensionScopes.clear();
  });
  useExtensionDetailsTabRenderer();
  useExtensionsPanel();
  useShowExtensionsCommand();
  useFolderExtensionInstallMenu();
  useFolderExtensionReloadMenu();
  useInstallExtensionFolderCommand();
  useNpmExtensionInstallMenuItem();
  useNpmExtensionCheckUpdatesMenuItem();
  useNpmExtensionUpdateMenuItem();
  useInstallNpmExtensionCommand();
  useKimiPluginsInstallMenu();
  useKimiMarketplaceDetailsTab();
  useKimiMarketplacePanelSection();
  useKimiPluginDetailSection();
  useBrowseKimiMarketplaceCommand();
  useInstallKimiPluginCommand();
  useKimiMarketplaceSettings();
  useExtHostBreakpointLanguages();
  useExtHostLegacySecretMigration();
  useExtHostAppearanceSettingsSlot();
  useExtHostProgressOverlaySlot();
  useExtHostViewProgressSlot();
  useExtHostChatInputNotificationsSlot();
  useExtHostChatStatusItemsSlot();
  useExtHostWebviewTabRenderer();
  useExtHostCommentsPanel();
  useExtHostQuickAccess();
  useExtHostViewContainers();
  useExtHostKeybindings();
  useExtHostExplorerContextMenu();
  useExtHostScmContextMenu();
  useExtHostEditorTitleContextMenu();
  useExtHostEditorTitleActions();
  useExtHostStatusBarItems();
  useExtHostEditorContextMenus();
  useMcpConversationsSetting();
  useMcpSettingsPanel();
  useManageMcpServersCommand();
  useRefreshMcpServersCommand();
  useMcpStatusBarItem();
  useSshGatewayRemover();
  useSshPromptListener();
  useSshHarnessesSettingsSection();
});
rootScope.run(() => {
  const workbench = rootScope.get(UiWorkbenchService);
  const editor = rootScope.get(UiEditorService);
  workbench.registerFileIconResolver(getContributedFileIconClass);
  editor.registerLanguageResolver(getContributedLanguageId);
  watch(
    activeContributions,
    () => {
      workbench.setThemeName(getContributedThemeName());
      editor.refreshLanguages();
    },
    { immediate: true },
  );
});
onScopeDispose(() => rootScope.dispose());

const sessions = rootScope.get(UiSessionsService);
const workbench = rootScope.get(UiWorkbenchService);
watchEffect(() => {
  const title = sessions.current.value?.title.trim();
  document.title = title ? `${title} — Harness` : "Harness — Agent Workbench";
});
watchEffect(() => {
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", workbench.theme.value === "light" ? "#fafafd" : "#191a1b");
});
</script>

<template>
  <WorkbenchShell />
  <NotificationCenter />
</template>

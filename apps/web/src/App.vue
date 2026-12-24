<script setup lang="ts">
import { onScopeDispose, toValue, watchEffect } from "vue";
import { createDescriptor, Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { UiInteractionService } from "@harness/user-interaction/ui";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiChatMenuService } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { useCompactionNoticeWorkbench } from "@harness/compaction-notice/workbench";
import { useContextUsageSlot } from "@harness/context-usage/workbench";
import { TokenUsageDialog, UiTokenUsageService } from "@harness/token-usage/ui";
import { useTokenUsageCommands, useTokenUsageStatusBar } from "@harness/token-usage/workbench";
import { UiCommandsService } from "@harness/ui-commands";
import { UiQuickAccessService } from "@harness/ui-quick-access";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { useKeybindingsSettingsSection } from "@harness/ui-keybindings/ui";
import { UiConfigService, UiConfigStoreService } from "@harness/config/ui";
import { useConfigLayers } from "@harness/config/workbench";
import { useVscodeConfigLayers } from "@harness/vscode-config/workbench";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiOutputService } from "@harness/ui-output";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionDigestService, useUiSessionAccessHooks } from "@harness/session-digest/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { AccessPolicyService } from "@harness/access";
import { UiAccessService } from "@harness/access/ui";
import { UiSessionPinService } from "@harness/session-pin/ui";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiStorageService } from "@harness/ui-storage";
import { UiTerminalService } from "@harness/terminal/ui";
import { useBrowserStatusBar } from "@harness/browser/workbench";
import { BrowserIframeHost, UiBrowserService } from "@harness/browser-proxy/ui";
import { useBrowserSessionTabs, useBrowserWorkbench } from "@harness/browser-proxy/workbench";
import { useBrowserToolsWorkbench } from "@harness/browser-tools/workbench";
import { UiCdpBrowserService } from "@harness/browser-cdp/ui";
import { useBrowserCdpWorkbench, useCdpBrowserSessionTabs } from "@harness/browser-cdp/workbench";
import { useBrowserAuthWorkbench } from "@harness/browser-auth/workbench";
import { UiWebviewService } from "@harness/ui-webview";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { UiFileDecorationsService } from "@harness/ui-file-decorations";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiPanelService } from "@harness/ui-panel";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiSettingsService } from "@harness/ui-settings";
import {
  UiEditorService,
  useEditorGatewaySync,
  useEditorQuickAccess,
  useEditorTabRenderers,
} from "@harness/ui-editor";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiScratchWorkspaceService } from "@harness/scratch-workspace/ui";
import { VscodeCommandsCompatService } from "@harness/vscode-commands-compat";
import { VscodeEnvCompatService } from "@harness/vscode-env-compat";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { VscodeConfigService } from "@harness/vscode-config";
import { StateSyncClientService } from "@harness/state-sync";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { useAcpModePickerSlot } from "@harness/acp-coding-agent/workbench";
import {
  useAcpAgentsSettingsPanel,
  useManageAcpAgentsCommand,
} from "@harness/configured-acp-agents/workbench";
import { useWorkspaceInstructionsSetting } from "@harness/session-instructions/workbench";
import { usePiAiProviderEditor } from "@harness/pi-ai/workbench";
import { useModelPickerSlot } from "@harness/model-selection/workbench";
import { useDeepSeekProviderEditor } from "@harness/deepseek/workbench";
import { UiProviderManagerService } from "@harness/provider-manager/ui";
import {
  useManageProvidersCommand,
  useProviderManagerPanel,
} from "@harness/provider-manager/workbench";
import {
  useAgentPresetHeaderSelectorSlot,
  useAgentPresetLockedBadgeSlot,
} from "@harness/agent-preset/workbench";
import { useCodexCodeModeWorkbench } from "@harness/codex-code-mode/workbench";
import { usePiToolsWorkbench } from "@harness/pi-tools/workbench";
import {
  useChatPrimaryView,
  useChatEmptyWorkspaceContext,
  useChatReleaseToolsKeybinding,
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
  useCoreChatServices,
  useNewConversationCommand,
  useSessionWorkspaceRoots,
  useConversationStatusBar,
} from "@harness/ui-chat-workbench/workbench";
import { useConversationOutlinePanel } from "@harness/chat-outline/workbench";
import { useSessionsPanel } from "@harness/ui-session-tree/workbench";
import { UiExtensionClient, UiExtensionsService } from "@harness/extensions/ui";
import {
  useExtensionDetailsTabRenderer,
  useExtensionsPanel,
  useFolderExtensionInstallMenu,
  useFolderExtensionReloadMenu,
  useInstallExtensionFolderCommand,
  useRemoteWebExtensions,
  useShowExtensionsCommand,
  useWebExtensions,
} from "@harness/extensions/workbench";
import { WebRemotePackageClient } from "@harness/remote-package-web";
import { hostApi } from "virtual:harness-host-api";
import {
  useInstallNpmExtensionCommand,
  useNpmExtensionCheckUpdatesMenuItem,
  useNpmExtensionInstallMenuItem,
  useNpmExtensionUpdateMenuItem,
} from "@harness/extensions-npm/workbench";
import {
  useVscodeCatalogDetailsTab,
  useVscodeExtensionDependencyGuard,
  useVscodeExtensionDetailSection,
  useVscodeExtensionsPanelSection,
  useVscodeExtensionsSettings,
  useVscodeExtensionsTitleMenu,
} from "@harness/extensions-vscode/workbench";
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
  useSessionArchiveSessionMenu,
  useSessionArchiveSettingsSection,
} from "@harness/session-archive/workbench";
import { UiSessionSearchService } from "@harness/session-search/ui";
import {
  useSessionSearchKeybindings,
  useSessionSearchPanel,
  useSessionSearchSettingsSection,
} from "@harness/session-search/workbench";
import { UiChatRewindService } from "@harness/chat-rewind/ui";
import {
  useChatRewindChatSetup,
  useChatRewindPromptButton,
  useChatRewindPromptMenu,
} from "@harness/chat-rewind/workbench";
import { UiSessionForkService } from "@harness/session-fork/ui";
import {
  useSessionForkChatSetup,
  useSessionForkPromptMenu,
  useSessionForkSessionLabelHook,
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
import { useCodexPlanComposerSlot } from "@harness/codex-plan/workbench";
import { useDshPlanComposerSlot } from "@harness/dsh-plan/workbench";
import { useKimiGoalComposerSlot } from "@harness/kimi-goal/workbench";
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
import { useKimiToggleTowerCommand, useKimiTowerComposerSlot } from "@harness/kimi-tower/workbench";
import { UiMcpService } from "@harness/mcp/ui";
import {
  useManageMcpServersCommand,
  useMcpConversationsSetting,
  useMcpSettingsPanel,
  useMcpStatusBarItem,
  useRefreshMcpServersCommand,
} from "@harness/mcp/workbench";
import { useScmChangesPanel, useScmStatusBar } from "@harness/ui-scm/workbench";
import {
  useFilesPanel,
  useFilesRevealCommand,
  useWorkspaceEditorScope,
  useWorkspaceQuickAccess,
} from "@harness/ui-explorer/workbench";
import {
  useCreateWorkspaceCommand,
  useSessionsPanelCreateWorkspaceAction,
  useWorkspacePrimaryView,
} from "@harness/ui-workspace-settings/workbench";
import { useTerminalHeaderTitleSlot, useTerminalPanel } from "@harness/terminal/workbench";
import { useWorkspaceSecondarySidebar, WorkbenchShell } from "@harness/ui-workbench-shell";
import { useTelemetrySettings } from "@harness/telemetry/workbench";
import {
  useExtHostAppearanceSettingsSlot,
  useExtHostBreakpointLanguages,
  useExtHostChatInputNotificationsSlot,
  useExtHostChatStatusItemsSlot,
  useExtHostCommentsPanel,
  useExtHostContributions,
  useExtHostEditorContextMenus,
  useExtHostEditorTitleActions,
  useExtHostEditorTitleContextMenu,
  useExtHostExplorerContextMenu,
  useExtHostFileDecorations,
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
import { UiPromptStashService } from "@harness/ui-prompt-stash";
import { PromptStashUiBridge } from "@harness/ui-prompt-stash/ui";
import { usePromptStash } from "@harness/ui-prompt-stash/workbench";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { FsService } from "@harness/fs";
import { useHarnessFsProvider } from "@harness/fs/ui";
import { UiGatewayService, UiGatewayTransport } from "@harness/gateway/ui";
import { WebUiGatewayTransport } from "@harness/gateway/web-client";
import {
  useConnectionStatusBar,
  useGatewaySettingsHost,
  useHarnessesSettingsSection,
} from "@harness/gateway/workbench";
import {
  useAddRemoteWorkspaceCommand,
  useSshGatewayRemover,
  useSshHarnessesSettingsSection,
  useSshPromptListener,
} from "@harness/harness-ssh/workbench";

const rootScope = Scope.createRoot({ id: "web" });
rootScope.provideAll([
  UiStorageService,
  UiPromptStashService,
  PromptStashUiBridge,
  UiNotificationService,
  UiTabsService,
  UiThemeService,
  UiFileDecorationsService,
  UiFileIconsService,
  UiPrimarySidebarService,
  UiSecondarySidebarService,
  UiPanelService,
  UiSettingsService,
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  [UiGatewayTransport, WebUiGatewayTransport],
  AccessPolicyService,
  createDescriptor(UiAccessService, {
    initialAuthority: () => toValue(rootScope.get(UiGatewayTransport).readyAuthority),
  }),
  createDescriptor(UiGatewayService, [UiMcpService, UiExtensionClient, UiConfigStoreService]),
  createDescriptor(FsService, { allowFallbackForwarding: true }),
  RpcClientService,
  StreamClientService,
  StateSyncClientService,
  UiSessionStatusService,
  UiInteractionService,
  UiSessionLauncherService,
  UiSessionManagerService,
  UiSessionDigestService,
  UiSessionTitleService,
  UiSessionPinService,
  UiSessionArchiveService,
  UiSessionSearchService,
  UiChatMenuService,
  UiChatRewindService,
  UiSessionForkService,
  UiSidechatService,
  UiSidechatFillService,
  UiKimiSwarmService,
  UiMcpService,
  UiExtensionsService,
  UiAgentPresetService,
  UiProviderManagerService,
  UiModelSelectionService,
  UiTokenUsageService,
  UiChatManagerService,
  MarkdownHighlighterService,
  UiCommandsService,
  UiQuickAccessService,
  UiKeybindingsService,
  UiConfigStoreService,
  UiConfigService,
  VscodeConfigService,
  UiStatusBarService,
  UiQuickInputService,
  UiOutputService,
  UiEditorService,
  UiBreakpointsService,
  UiFilePickerService,
  UiWorkspaceManagerService,
  UiScratchWorkspaceService,
  VscodeWorkspaceCompatService,
  VscodeLanguagesCompatService,
  VscodeWindowCompatService,
  VscodeCommandsCompatService,
  VscodeEnvCompatService,
  UiTerminalService,
  UiBrowserService,
  UiCdpBrowserService,
  UiWebviewService,
  createDescriptor(WebRemotePackageClient, { hostApi }),
  UiExtensionClient,
  ExtensionHostClientService,
]);
provideScope(rootScope);
rootScope.setup(() => {
  useUiSessionAccessHooks();
  useConfigLayers();
  useVscodeConfigLayers();
  useCoreChatServices();
  useNewConversationCommand();
  useChatReleaseToolsKeybinding();
  useChatWelcomeView();
  useChatTabRenderer();
  useChatPrimaryView();
  useChatTabTitleSync();
  useChatStartupRestore();
  useChatWorkspaceSync();
  useChatEmptyWorkspaceContext();
  useSessionWorkspaceRoots();
  useChatSlashCommands();
  useChatSessionOpenTabHook();
  useChatSessionOpenHook();
  useChatSidechatCleanup();
  useChatSessionRemoveHook();
  useChatSessionArchiveHook();
  usePiToolsWorkbench();
  useCodexCodeModeWorkbench();
  useAgentPresetHeaderSelectorSlot();
  useAgentPresetLockedBadgeSlot();
  useModelPickerSlot();
  useCompactionNoticeWorkbench();
  useContextUsageSlot();
  useTokenUsageStatusBar();
  useTokenUsageCommands();
  useProviderManagerPanel();
  useDeepSeekProviderEditor();
  usePiAiProviderEditor();
  useManageProvidersCommand();
  useAcpModePickerSlot();
  useWorkspaceInstructionsSetting();
  useAcpAgentsSettingsPanel();
  useManageAcpAgentsCommand();
  useSessionsPanel();
  useSessionSearchSettingsSection();
  useSessionSearchKeybindings();
  useSessionSearchPanel();
  useSessionArchiveSettingsSection();
  useSessionArchiveSessionMenu();
  useChatRewindPromptButton();
  useChatRewindPromptMenu();
  useChatRewindChatSetup();
  useSessionForkTurnButton();
  useSessionForkSessionLabelHook();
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
  useWorkspaceEditorScope();
  useWorkspacePrimaryView();
  useWorkspaceSecondarySidebar();
  useFilesPanel();
  useCreateWorkspaceCommand();
  useAddRemoteWorkspaceCommand();
  useSessionsPanelCreateWorkspaceAction();
  rootScope.get(UiScratchWorkspaceService);
  useOutputPanel();
  useTerminalHeaderTitleSlot();
  useTerminalPanel();
  useBrowserWorkbench();
  useBrowserToolsWorkbench();
  useBrowserCdpWorkbench();
  useBrowserAuthWorkbench();
  useBrowserSessionTabs();
  useCdpBrowserSessionTabs();
  useBrowserStatusBar();
  useScmStatusBar();
  useScmChangesPanel();
  useConversationOutlinePanel();
  useConversationStatusBar();
  useEditorTabRenderers();
  useEditorQuickAccess();
  useWorkspaceQuickAccess();
  useKeybindingsSettingsSection();
  usePromptStash();
  useWebExtensions();
  useRemoteWebExtensions((harnessId) =>
    createDescriptor(WebRemotePackageClient, { hostApi, harnessId, hostScope: rootScope }),
  );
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
  useVscodeCatalogDetailsTab();
  useVscodeExtensionDetailSection();
  useVscodeExtensionsPanelSection();
  useVscodeExtensionsTitleMenu();
  useVscodeExtensionsSettings();
  useVscodeExtensionDependencyGuard();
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
  useExtHostFileDecorations();
  useExtHostScmContextMenu();
  useExtHostEditorTitleContextMenu();
  useExtHostEditorTitleActions();
  useExtHostStatusBarItems();
  useExtHostEditorContextMenus();
  useExtHostContributions();
  useMcpConversationsSetting();
  useTelemetrySettings();
  useMcpSettingsPanel();
  useManageMcpServersCommand();
  useRefreshMcpServersCommand();
  useMcpStatusBarItem();
  useSshGatewayRemover();
  useSshPromptListener();
  useSshHarnessesSettingsSection();
  useGatewaySettingsHost();
  useHarnessesSettingsSection();
  useConnectionStatusBar();
  useHarnessFsProvider();
  useEditorGatewaySync();
});
onScopeDispose(() => rootScope.dispose());

const sessions = rootScope.get(UiSessionManagerService);
const sessionTitles = rootScope.get(UiSessionTitleService);
const theme = rootScope.get(UiThemeService);
watchEffect(() => {
  const currentId = sessions.current.value?.id;
  const title = currentId ? sessionTitles.title(currentId).trim() : "";
  document.title = title ? `${title} — Harness` : "Harness — Agent Workbench";
});
watchEffect(() => {
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme.theme.value === "light" ? "#fafafd" : "#191a1b");
});
</script>

<template>
  <WorkbenchShell />
  <BrowserIframeHost />
  <TokenUsageDialog />
  <NotificationCenter />
</template>

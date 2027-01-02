import { createDescriptor, type Scope, useServices } from "@harness/di";
import { hostApi } from "virtual:harness-host-api";
import { useAcpModePickerSlot } from "@harness/acp-coding-agent/workbench";
import {
  useAgentPresetChatSetup,
  useAgentPresetSettingsSection,
} from "@harness/agent-preset/workbench";
import { useBrowserAuthWorkbench } from "@harness/browser-auth/workbench";
import { UiCdpBrowserService } from "@harness/browser-cdp/ui";
import { useBrowserCdpWorkbench, useCdpBrowserSessionTabs } from "@harness/browser-cdp/workbench";
import { UiBrowserService } from "@harness/browser-proxy/ui";
import { useBrowserSessionTabs, useBrowserWorkbench } from "@harness/browser-proxy/workbench";
import { useBrowserToolsWorkbench } from "@harness/browser-tools/workbench";
import { useBrowserStatusBar } from "@harness/browser/workbench";
import { useConversationOutlinePanel } from "@harness/chat-outline/workbench";
import { UiChatRewindService } from "@harness/chat-rewind/ui";
import {
  useChatRewindChatSetup,
  useChatRewindPromptButton,
  useChatRewindPromptMenu,
} from "@harness/chat-rewind/workbench";
import { useCodexCodeModeWorkbench } from "@harness/codex-code-mode/workbench";
import { useCodexPlanComposerSlot } from "@harness/codex-plan/workbench";
import { useCompactionNoticeWorkbench } from "@harness/compaction-notice/workbench";
import {
  useAcpAgentsSettingsPanel,
  useManageAcpAgentsCommand,
} from "@harness/configured-acp-agents/workbench";
import { useContextUsageSlot } from "@harness/context-usage/workbench";
import { useAsrComposerSlot } from "@harness/asr/workbench";
import { useDeepSeekProviderEditor } from "@harness/deepseek/workbench";
import { useDshPlanComposerSlot } from "@harness/dsh-plan/workbench";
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
import { UiExtensionsService } from "@harness/extensions/ui";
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
import {
  useAddRemoteWorkspaceCommand,
  useSshGatewayRemover,
  useSshHarnessesSettingsSection,
  useSshPromptListener,
} from "@harness/harness-ssh/workbench";
import { useKimiGoalComposerSlot } from "@harness/kimi-goal/workbench";
import { useKimiPlanComposerSlot } from "@harness/kimi-plan/workbench";
import {
  useBrowseKimiMarketplaceCommand,
  useInstallKimiPluginCommand,
  useKimiMarketplaceDetailsTab,
  useKimiMarketplacePanelSection,
  useKimiMarketplaceSettings,
  useKimiPluginDetailSection,
  useKimiPluginsInstallMenu,
} from "@harness/kimi-plugins/workbench";
import { UiKimiSwarmService } from "@harness/kimi-swarm/ui";
import {
  useKimiOpenTasksCommand,
  useKimiSwarmComposerSlot,
  useKimiSwarmToolCallSlot,
  useKimiTasksPanel,
  useKimiToggleSwarmCommand,
  useSubagentInspectorTab,
} from "@harness/kimi-swarm/workbench";
import {
  useKimiToggleTowerCommand,
  useKimiTowerComposerSlot,
  useKimiTowerStatusBar,
} from "@harness/kimi-tower/workbench";
import {
  useManageMcpServersCommand,
  useMcpConversationsSetting,
  useMcpSettingsPanel,
  useMcpStatusBarItem,
  useRefreshMcpServersCommand,
} from "@harness/mcp/workbench";
import { usePiAiProviderEditor } from "@harness/pi-ai/workbench";
import { usePiToolsWorkbench } from "@harness/pi-tools/workbench";
import { useVisualWorkbench } from "@harness/visual/workbench";
import { UiProviderManagerService } from "@harness/provider-manager/ui";
import {
  useManageProvidersCommand,
  useProviderManagerPanel,
} from "@harness/provider-manager/workbench";
import { WebRemotePackageClient } from "@harness/remote-package-web";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import {
  useSessionArchiveSessionMenu,
  useSessionArchiveSettingsSection,
} from "@harness/session-archive/workbench";
import { UiSessionForkService } from "@harness/session-fork/ui";
import {
  useSessionForkChatSetup,
  useSessionForkPromptMenu,
  useSessionForkSessionLabelHook,
  useSessionForkTurnButton,
  useSessionForkTurnMenu,
} from "@harness/session-fork/workbench";
import { useWorkspaceInstructionsSetting } from "@harness/session-instructions/workbench";
import { UiSessionSearchService } from "@harness/session-search/ui";
import {
  useSessionSearchKeybindings,
  useSessionSearchPanel,
  useSessionSearchSettingsSection,
} from "@harness/session-search/workbench";
import { useShareHostWorkbench } from "@harness/share-host/workbench";
import { UiShareService } from "@harness/share/ui";
import { useShareWorkbench } from "@harness/share/workbench";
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
import {
  useSubagentInteractionNotifications,
  useSubagentMailMessageView,
  useSubagentSessionLabelHook,
} from "@harness/subagent/workbench";
import { useTelemetrySettings } from "@harness/telemetry/workbench";
import { usePtcWorkbench } from "@harness/the-ptc/workbench";
import { UiTerminalService } from "@harness/terminal/ui";
import { useTerminalHeaderTitleSlot, useTerminalPanel } from "@harness/terminal/workbench";
import { UiTokenUsageService } from "@harness/token-usage/ui";
import { useTokenUsageCommands, useTokenUsageStatusBar } from "@harness/token-usage/workbench";
import { UiDecisionQueueService } from "@harness/decision-queue/ui";
import {
  useDecisionQueueCommands,
  useDecisionQueueStatusBar,
} from "@harness/decision-queue/workbench";
import {
  useAutomationCommands,
  useAutomationPanel,
  useAutomationStatusBar,
} from "@harness/automation/workbench";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import { useConversationStatusBar } from "@harness/ui-chat-workbench/workbench";
import {
  UiEditorService,
  useEditorGatewaySync,
  useEditorQuickAccess,
  useEditorTabRenderers,
} from "@harness/ui-editor";
import {
  useFilesPanel,
  useFilesRevealCommand,
  useWorkspaceEditorScope,
  useWorkspaceQuickAccess,
} from "@harness/ui-explorer/workbench";
import { useOutputPanel } from "@harness/ui-output/workbench";
import { UiPromptStashService } from "@harness/ui-prompt-stash";
import { PromptStashUiBridge } from "@harness/ui-prompt-stash/ui";
import { usePromptStash } from "@harness/ui-prompt-stash/workbench";
import { useScmChangesPanel, useScmStatusBar } from "@harness/ui-scm/workbench";
import { UiSidechatFillService } from "@harness/ui-sidechat-fill";
import { useSidechatFillTurnButton } from "@harness/ui-sidechat-fill/workbench";
import { UiWebviewService } from "@harness/ui-webview";
import { VscodeCommandsCompatService } from "@harness/vscode-commands-compat";
import { VscodeConfigService } from "@harness/vscode-config";
import { useVscodeConfigLayers } from "@harness/vscode-config/workbench";
import { VscodeEnvCompatService } from "@harness/vscode-env-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import {
  useExtHostAppearanceSettingsSlot,
  useExtHostBreakpointLanguages,
  useExtHostChatInputNotificationsSlot,
  useExtHostChatStatusItemsSlot,
  useExtHostCommentsPanel,
  useExtHostContributions,
  useExtHostCustomEditors,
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
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import {
  useConnectionStatusBar,
  useGatewaySettingsHost,
  useHarnessesSettingsSection,
} from "@harness/gateway/workbench";

export function setupDeferredFeatures(rootScope: Scope): void {
  rootScope.setup(() => {
    useServices([
      UiPromptStashService,
      PromptStashUiBridge,
      UiSessionArchiveService,
      UiShareService,
      UiSessionSearchService,
      UiChatRewindService,
      UiSessionForkService,
      UiSidechatService,
      UiSidechatFillService,
      UiKimiSwarmService,
      UiExtensionsService,
      UiProviderManagerService,
      UiTokenUsageService,
      UiDecisionQueueService,
      VscodeConfigService,
      UiEditorService,
      UiBreakpointsService,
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
      ExtensionHostClientService,
    ]);

    useVscodeConfigLayers();
    usePiToolsWorkbench();
    useCodexCodeModeWorkbench();
    useVisualWorkbench();
    usePtcWorkbench();
    useCompactionNoticeWorkbench();
    useContextUsageSlot();
    useAsrComposerSlot();
    useTokenUsageStatusBar();
    useTokenUsageCommands();
    useDecisionQueueStatusBar();
    useDecisionQueueCommands();
    useAutomationPanel();
    useAutomationCommands();
    useAutomationStatusBar();
    useProviderManagerPanel();
    useDeepSeekProviderEditor();
    usePiAiProviderEditor();
    useManageProvidersCommand();
    useAcpModePickerSlot();
    useWorkspaceInstructionsSetting();
    useAcpAgentsSettingsPanel();
    useManageAcpAgentsCommand();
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
    useAgentPresetChatSetup("codex", () => useCodexPlanComposerSlot(), { requireActive: true });
    useAgentPresetChatSetup("dsh", () => useDshPlanComposerSlot(), { requireActive: true });
    useAgentPresetChatSetup("kimi-coding-agent", ({ sessionId }) => {
      useKimiGoalComposerSlot();
      useKimiSwarmComposerSlot(sessionId);
      useKimiTowerComposerSlot();
    });
    useAgentPresetChatSetup("kimi-coding-agent", () => useKimiPlanComposerSlot(), {
      requireActive: true,
    });
    useSubagentInspectorTab();
    useKimiSwarmToolCallSlot();
    useKimiTasksPanel();
    useKimiOpenTasksCommand();
    useKimiToggleSwarmCommand();
    useKimiTowerStatusBar();
    useKimiToggleTowerCommand();
    useFilesRevealCommand();
    useWorkspaceEditorScope();
    useFilesPanel();
    useAddRemoteWorkspaceCommand();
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
    useExtHostCustomEditors();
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
    useAgentPresetSettingsSection();
    useMcpSettingsPanel();
    useManageMcpServersCommand();
    useRefreshMcpServersCommand();
    useMcpStatusBarItem();
    useSshGatewayRemover();
    useSshPromptListener();
    useSshHarnessesSettingsSection();
    useShareWorkbench();
    useShareHostWorkbench();
    useGatewaySettingsHost();
    useHarnessesSettingsSection();
    useConnectionStatusBar();
    useEditorGatewaySync();
  });
}

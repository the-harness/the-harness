<script setup lang="ts">
import {
  defineAsyncComponent,
  onMounted,
  onScopeDispose,
  ref,
  toValue,
  watch,
  watchEffect,
} from "vue";
import { createDescriptor, Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { UiInteractionService } from "@harness/user-interaction/ui";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import {
  useAgentPresetHeaderSelectorSlot,
  useAgentPresetLockedBadgeSlot,
} from "@harness/agent-preset/workbench";
import { UiChatMenuService } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { useModelPickerSlot } from "@harness/model-selection/workbench";
import { UiCommandsService } from "@harness/ui-commands";
import { UiQuickAccessService } from "@harness/ui-quick-access";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { useKeybindingsSettingsSection } from "@harness/ui-keybindings/ui";
import { UiConfigService, UiConfigStoreService } from "@harness/config/ui";
import { useConfigLayers } from "@harness/config/workbench";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiOutputService } from "@harness/ui-output";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiSessionListService } from "@harness/session-list/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiAutomationService } from "@harness/automation/ui";
import { UiSessionDigestService, useUiSessionAccessHooks } from "@harness/session-digest/ui";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { AccessPolicyService } from "@harness/access";
import { UiAccessService } from "@harness/access/ui";
import { UiSessionPinService } from "@harness/session-pin/ui";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { UiFileDecorationsService } from "@harness/ui-file-decorations";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiPanelService } from "@harness/ui-panel";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiSettingsService } from "@harness/ui-settings";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiScratchWorkspaceService } from "@harness/scratch-workspace/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import {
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
} from "@harness/ui-chat-workbench/workbench";
import { useSessionsPanel } from "@harness/session-list/workbench";
import { UiMentionService, useMentions } from "@harness/mentions/ui";
import { useSessionMentions } from "@harness/session-mention/ui";
import {
  useCreateWorkspaceCommand,
  useSessionsPanelCreateWorkspaceAction,
  useWorkspacePrimaryView,
} from "@harness/ui-workspace-settings/workbench";
import { useWorkspaceSecondarySidebar, WorkbenchShell } from "@harness/ui-workbench-shell";
import { useTrajectoryPanel } from "@harness/trajectory/workbench";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { FsService } from "@harness/fs";
import { useHarnessFsProvider } from "@harness/fs/ui";
import { UiGatewayService, UiGatewayTransport } from "@harness/gateway/ui";
import { UiMcpService } from "@harness/mcp/ui";
import { UiExtensionClient } from "@harness/extensions/ui";
import { WebUiGatewayTransport } from "@harness/gateway/web-client";

const BrowserIframeHost = defineAsyncComponent(() =>
  import("@harness/browser-proxy/ui").then((m) => m.BrowserIframeHost),
);
const TokenUsageDialog = defineAsyncComponent(() =>
  import("@harness/token-usage/ui").then((m) => m.TokenUsageDialog),
);
const FactoryDashboardDialog = defineAsyncComponent(() =>
  import("@harness/decision-queue/ui").then((m) => m.FactoryDashboardDialog),
);
const ShareDialog = defineAsyncComponent(() =>
  import("@harness/share/ui").then((m) => m.ShareDialog),
);

const rootScope = Scope.createRoot({ id: "web" });
rootScope.provideAll([
  UiStorageService,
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
  UiMcpService,
  UiExtensionClient,
  createDescriptor(UiGatewayService, [UiMcpService, UiExtensionClient, UiConfigStoreService]),
  createDescriptor(FsService, { allowFallbackForwarding: true }),
  RpcClientService,
  StreamClientService,
  StateSyncClientService,
  UiSessionStatusService,
  UiInteractionService,
  UiSessionLauncherService,
  UiSessionListService,
  UiSessionManagerService,
  UiAutomationService,
  UiSessionDigestService,
  UiSessionDraftService,
  UiSessionTitleService,
  UiSessionPinService,
  UiChatMenuService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiMentionService,
  UiChatManagerService,
  MarkdownHighlighterService,
  UiCommandsService,
  UiQuickAccessService,
  UiKeybindingsService,
  UiConfigStoreService,
  UiConfigService,
  UiStatusBarService,
  UiQuickInputService,
  UiOutputService,
  UiFilePickerService,
  UiWorkspaceManagerService,
  UiScratchWorkspaceService,
]);
provideScope(rootScope);
if (import.meta.env.DEV) {
  (globalThis as typeof globalThis & { __HARNESS_APP_SCOPE__?: Scope }).__HARNESS_APP_SCOPE__ =
    rootScope;
}
rootScope.setup(() => {
  useUiSessionAccessHooks();
  useConfigLayers();
  useCoreChatServices();
  useNewConversationCommand();
  useChatReleaseToolsKeybinding();
  useChatWelcomeView();
  useChatTabRenderer();
  useChatTabTitleSync();
  useChatStartupRestore();
  useChatWorkspaceSync();
  useChatEmptyWorkspaceContext();
  useSessionWorkspaceRoots();
  useChatSlashCommands();
  useMentions();
  useSessionMentions();
  useChatSessionOpenTabHook();
  useChatSessionOpenHook();
  useChatSidechatCleanup();
  useChatSessionRemoveHook();
  useChatSessionArchiveHook();
  useAgentPresetHeaderSelectorSlot();
  useAgentPresetLockedBadgeSlot();
  useModelPickerSlot();
  useSessionsPanel();
  useWorkspacePrimaryView();
  useWorkspaceSecondarySidebar();
  useTrajectoryPanel();
  useCreateWorkspaceCommand();
  useSessionsPanelCreateWorkspaceAction();
  rootScope.get(UiScratchWorkspaceService);
  useKeybindingsSettingsSection();
  useHarnessFsProvider();
});
onScopeDispose(() => rootScope.dispose());

const deferredReady = ref(false);
onMounted(() => {
  void import("./deferred-features.ts").then(({ setupDeferredFeatures }) => {
    if (rootScope.isDisposed) return;
    setupDeferredFeatures(rootScope);
    deferredReady.value = true;
  });
});

const sessions = rootScope.get(UiSessionManagerService);
const sessionTitles = rootScope.get(UiSessionTitleService);
const theme = rootScope.get(UiThemeService);
watchEffect(() => {
  const currentId = sessions.activeId.value;
  const title = currentId ? sessionTitles.title(currentId).trim() : "";
  document.title = title ? `${title} — Harness` : "Harness — Agent Workbench";
});
watch(
  theme.theme,
  () => {
    const surface = getComputedStyle(document.documentElement)
      .getPropertyValue("--h-surface")
      .trim();
    if (surface) {
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", surface);
    }
  },
  { immediate: true, flush: "post" },
);
</script>

<template>
  <WorkbenchShell />
  <BrowserIframeHost v-if="deferredReady" />
  <TokenUsageDialog v-if="deferredReady" />
  <FactoryDashboardDialog v-if="deferredReady" />
  <ShareDialog v-if="deferredReady" />
  <NotificationCenter />
</template>

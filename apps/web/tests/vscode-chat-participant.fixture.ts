import { brand } from "@harness/brand";
import { createDescriptor, Scope } from "@harness/di";
import { FsService } from "@harness/fs";
import { provideScope } from "@harness/ui-di";
import { wireDirectRpcFsFixture } from "./fs-fixture-helper.ts";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { UiStorageService } from "@harness/ui-storage";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { SessionsPanel } from "@harness/ui-session-tree";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService, type SessionId } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import {
  useAgentPresetHeaderSelectorSlot,
  useAgentPresetLockedBadgeSlot,
} from "@harness/agent-preset/workbench";
import { useModelPickerSlot } from "@harness/model-selection/workbench";
import { useManageProvidersCommand, useProviderManagerPanel } from "@harness/provider-manager/workbench";
import { UiSettingsService } from "@harness/ui-settings";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatControlService } from "@harness/chat-control/ui";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useCoreChatServices } from "@harness/ui-chat-workbench/workbench";
import { UiCommandsService } from "@harness/ui-commands";
import { UiConfigService } from "@harness/config/ui";
import { VscodeConfigService } from "@harness/vscode-config";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiOutputService } from "@harness/ui-output";
import { UiScmService } from "@harness/ui-scm";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiTerminalService } from "@harness/terminal/ui";
import { UiWebviewService } from "@harness/ui-webview";
import { UiEditorService } from "@harness/ui-editor";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { VscodeEnvCompatService } from "@harness/vscode-env-compat";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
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
import { ChatPanel } from "@harness/ui-chat";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  UiStorageService,
  UiSettingsService,
  UiNotificationService,
  UiTabsService,
  UiThemeService,
  ...workbenchServices,
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  RpcClientService,
  StreamClientService,
  StateSyncClientService,
  UiSessionStatusService,
  UiSessionManagerService,
  UiSessionDigestService,
  UiSessionTitleService,
  UiWorkspaceManagerService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
  UiSessionLauncherService,
  UiCommandsService,
  UiConfigService,
  VscodeConfigService,
  UiOutputService,
  UiQuickInputService,
  UiFilePickerService,
  UiStatusBarService,
  UiTerminalService,
  UiScmService,
  UiWebviewService,
  createDescriptor(FsService, { allowFallbackForwarding: true }),
  UiBreakpointsService,
  MarkdownHighlighterService,
  UiEditorService,
  VscodeEnvCompatService,
  VscodeLanguagesCompatService,
  VscodeWindowCompatService,
  VscodeWorkspaceCompatService,
  ExtensionHostClientService,
]);
scope.get(UiSessionManagerService).activeId.value = brand<SessionId>("conversation");
scope.setup(() => {
  useCoreChatServices();
  useAgentPresetHeaderSelectorSlot();
  useAgentPresetLockedBadgeSlot();
  useModelPickerSlot();
  useProviderManagerPanel();
  useManageProvidersCommand();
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
});
await scope.ready();
void wireDirectRpcFsFixture(scope, scope.get(UiEditorService));
const app = createApp({
  setup() {
    provideScope(scope);
    return () =>
      h("div", { style: "display:flex;width:1200px;height:800px" }, [
        h(SessionsPanel, { style: "width:260px;flex:none" }),
        h(ChatPanel, { style: "flex:1;min-width:0" }),
      ]);
  },
});
app.mount("#app");
export async function ready() {
  const models = scope.get(UiModelSelectionService);
  await models.ensureModels();
}
export function snapshot(sessionId = "conversation") {
  const brandedSessionId = brand<SessionId>(sessionId);
  const manager = scope.get(UiChatManagerService);
  const presets = scope.get(UiAgentPresetService);
  const sessionPresets = presets.forSession(brandedSessionId);
  const models = scope.get(UiModelSelectionService);
  const sessionModels = models.forSession(brandedSessionId);
  const transcript = manager.scope(brandedSessionId).get(UiChatTranscriptService);
  return {
    activeConversation: scope.get(UiSessionManagerService).current.value?.id,
    roots: scope.get(UiWorkspaceManagerService).activeRoots.value.map((root) => root.path),
    commands: scope.get(UiCommandsService).commands.value.map((command) => command.id),
    notifications: [...scope.get(ExtensionHostClientService).chatInputNotifications.values()],
    models: models.models.value,
    chatModels: sessionModels.models.value,
    presets: sessionPresets.presets.value,
    model: models.model.value,
    chatModel: sessionModels.model.value,
    preset: sessionPresets.preset.value,
    messages: transcript.messages.value,
    running: manager.scope(brandedSessionId).getOptional(UiChatControlService)?.isRunning.value ?? false,
  };
}
export function execute(command: string) {
  return scope.get(UiCommandsService).execute(command);
}
export function dispose() {
  app.unmount();
  scope.dispose();
}

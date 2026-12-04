import { createRootScope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { StateSyncClientService } from "@harness/state-sync";
import { Transport, WebTransport, WebTransportConnection } from "@harness/transport";
import { UiStorageService } from "@harness/ui-storage";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { SessionsPanel } from "@harness/ui-explorer";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { useAgentPresetWorkbench } from "@harness/agent-preset/workbench";
import { useConfiguredModelProvidersWorkbench } from "@harness/configured-model-providers/workbench";
import { UiSettingsService } from "@harness/ui-settings";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiCommandsService } from "@harness/ui-commands";
import { UiConfigService } from "@harness/ui-config";
import { VscodeConfigService } from "@harness/vscode-config";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiOutputService } from "@harness/ui-output";
import { UiScmService } from "@harness/ui-scm";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiTerminalService } from "@harness/terminal/ui";
import { UiWebviewService } from "@harness/ui-webview";
import { UiEditorService } from "@harness/ui-editor";
import { VscodeEnvCompatService } from "@harness/vscode-env-compat";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { useExtHostWorkbench } from "@harness/vscode-ext-host/workbench";
import { ChatPanel } from "@harness/ui-chat";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const scope = createRootScope();
scope.provideAll([
  UiStorageService,
  UiSettingsService,
  UiNotificationService,
  UiTabsService,
  UiWorkbenchService,
  WebTransportConnection,
  [Transport, WebTransport],
  RpcClientService,
  StreamClientService,
  StateSyncClientService,
  UiSessionStatusService,
  UiSessionsService,
  UiWorkspaceService,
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
  UiEditorService,
  VscodeEnvCompatService,
  VscodeLanguagesCompatService,
  VscodeWindowCompatService,
  VscodeWorkspaceCompatService,
  ExtensionHostClientService,
]);
scope.get(UiSessionsService).activeId.value = "conversation";
scope.setup(() => {
  useAgentPresetWorkbench();
  useConfiguredModelProvidersWorkbench();
  useExtHostWorkbench();
});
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
  const presets = scope.get(UiAgentPresetService);
  const models = scope.get(UiModelSelectionService);
  await Promise.all([models.refreshModels(), presets.refreshPresets()]);
}
export function snapshot(sessionId = "conversation") {
  const manager = scope.get(UiChatManagerService);
  const presets = scope.get(UiAgentPresetService);
  const sessionPresets = presets.forSession(sessionId);
  const models = scope.get(UiModelSelectionService);
  const sessionModels = models.forSession(sessionId);
  const transcript = manager.transcript(sessionId);
  return {
    activeConversation: scope.get(UiSessionsService).current.value?.id,
    roots: scope.get(UiWorkspaceService).activeRoots.value,
    commands: scope.get(UiCommandsService).commands.value.map((command) => command.id),
    notifications: [...scope.get(ExtensionHostClientService).chatInputNotifications.values()],
    models: models.models.value,
    chatModels: sessionModels.models.value,
    presets: sessionPresets.presets.value,
    model: models.model.value,
    chatModel: sessionModels.model.value,
    preset: sessionPresets.preset.value,
    messages: transcript.messages.value,
    running: manager.isRunning(sessionId),
  };
}
export function execute(command: string) {
  return scope.get(UiCommandsService).execute(command);
}
export function dispose() {
  app.unmount();
  scope.dispose();
}

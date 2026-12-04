<script setup lang="ts">
import { onScopeDispose, watch, watchEffect } from "vue";
import { createDescriptor, createRootScope } from "@harness/di";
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
import { Transport } from "@harness/transport";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { useConfiguredAcpAgentsWorkbench } from "@harness/configured-acp-agents/workbench";
import { useConfiguredModelProvidersWorkbench } from "@harness/configured-model-providers/workbench";
import { useAgentPresetWorkbench } from "@harness/agent-preset/workbench";
import { usePiToolsWorkbench } from "@harness/pi-tools/workbench";
import { useChatWorkbench } from "@harness/ui-chat-workbench/workbench";
import { useExtensionsWorkbench } from "@harness/ui-extensions";
import { UiPluginClient } from "@harness/plugins/ui";
import { useWebPlugins } from "@harness/plugins/web";
import { useNpmPluginsWorkbench } from "@harness/plugins-npm/workbench";
import { useKimiPluginsWorkbench } from "@harness/kimi-plugins/workbench";
import { useOutputWorkbench } from "@harness/ui-output/workbench";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import { useSessionArchiveWorkbench } from "@harness/session-archive/workbench";
import { useSessionForkWorkbench } from "@harness/session-fork/workbench";
import { useSidechatWorkbench } from "@harness/sidechat/workbench";
import { useSidechatFillWorkbench } from "@harness/ui-sidechat-fill/workbench";
import { useSubagentWorkbench } from "@harness/subagent/workbench";
import { useKimiGoalWorkbench } from "@harness/kimi-goal/workbench";
import { useKimiSwarmWorkbench } from "@harness/kimi-swarm/workbench";
import { useKimiTowerWorkbench } from "@harness/kimi-tower/workbench";
import { UiMcpService, useMcpWorkbench } from "@harness/mcp/ui";
import { UiScmService } from "@harness/ui-scm";
import { useScmWorkbench } from "@harness/ui-scm/workbench";
import { useSessionsWorkbench, useWorkspaceWorkbench } from "@harness/ui-explorer/workbench";
import { useTerminalWorkbench } from "@harness/terminal/workbench";
import { WorkbenchShell } from "@harness/ui-workbench-shell";
import { useExtHostWorkbench } from "@harness/vscode-ext-host/workbench";
import { WebTransport, WebTransportConnection } from "@harness/transport";
import { UiGatewayService } from "@harness/gateway/ui";
import { useSshHarnessWorkbench } from "@harness/harness-ssh/ui";

const rootScope = createRootScope({ id: "web" });
rootScope.provideAll([
  UiStorageService,
  UiNotificationService,
  UiTabsService,
  UiWorkbenchService,
  UiSettingsService,
  WebTransportConnection,
  [Transport, WebTransport],
  createDescriptor(UiGatewayService, [UiMcpService, UiPluginClient]),
  RpcClientService,
  StreamClientService,
  StateSyncClientService,
  UiSessionStatusService,
  UiInteractionService,
  UiSessionLauncherService,
  UiSessionsService,
  UiSessionArchiveService,
  UiAgentPresetService,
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
  UiPluginClient,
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
  useChatWorkbench();
  usePiToolsWorkbench();
  useAgentPresetWorkbench();
  useConfiguredModelProvidersWorkbench();
  useConfiguredAcpAgentsWorkbench();
  useSessionsWorkbench();
  useSessionArchiveWorkbench();
  useSessionForkWorkbench();
  useSidechatWorkbench();
  useSidechatFillWorkbench();
  useSubagentWorkbench();
  useKimiGoalWorkbench();
  useKimiSwarmWorkbench();
  useKimiTowerWorkbench();
  useWorkspaceWorkbench();
  rootScope.get(UiScratchWorkspaceService);
  useOutputWorkbench();
  useTerminalWorkbench();
  useScmWorkbench();
  useWebPlugins();
  useExtensionsWorkbench();
  useNpmPluginsWorkbench();
  useKimiPluginsWorkbench();
  useExtHostWorkbench();
  useMcpWorkbench();
  useSshHarnessWorkbench();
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

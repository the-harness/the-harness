// @unocss-include
import { defineSetup, inject } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { UiCommandsService } from "@harness/ui-commands";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSettingsService } from "@harness/ui-settings";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { SshHarnessRpcContract } from "../contract.ts";
import { startSshPromptListener } from "./prompts.ts";
import { addRemoteWorkspaceFromInput } from "./remoteWorkspace.ts";
import SshHarnessesSection from "./SshHarnessesSection.vue";

export const useSshGatewayRemover = defineSetup(() => {
  const sshRpc = inject(RpcClientService).use(SshHarnessRpcContract);
  inject(UiGatewayService).useRemover("ssh", (harnessId) => sshRpc.remove({ harnessId }));
});

export const useSshPromptListener = defineSetup(() => {
  startSshPromptListener(
    inject(StreamClientService),
    inject(RpcClientService),
    inject(UiQuickInputService),
  );
});

export const useSshHarnessesSettingsSection = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "harnesses",
    label: "Harnesses",
    display: "full",
    search: "section",
    scope: "global",
    component: SshHarnessesSection,
  });
});

export const useAddRemoteWorkspaceCommand = defineSetup(() => {
  const quickInput = inject(UiQuickInputService);
  const sshRpc = inject(RpcClientService).use(SshHarnessRpcContract);
  const gateway = inject(UiGatewayService);
  const notifications = inject(UiNotificationService);
  const filePicker = inject(UiFilePickerService);
  const workspaces = inject(UiWorkspaceManagerService);
  const tabs = inject(UiTabsService);
  inject(UiCommandsService).useCommand(
    "add-remote-workspace",
    () =>
      addRemoteWorkspaceFromInput(
        quickInput,
        sshRpc,
        gateway,
        notifications,
        filePicker,
        workspaces,
        tabs,
      ),
    { title: "Add Remote Workspace...", icon: "i-codicon-remote" },
  );
});

export const useSessionsPanelAddRemoteAction = defineSetup(() => {
  const quickInput = inject(UiQuickInputService);
  const sshRpc = inject(RpcClientService).use(SshHarnessRpcContract);
  const gateway = inject(UiGatewayService);
  const notifications = inject(UiNotificationService);
  const filePicker = inject(UiFilePickerService);
  const workspaces = inject(UiWorkspaceManagerService);
  const tabs = inject(UiTabsService);
  const action = {
    id: "add-remote-workspace-action",
    title: "Add remote workspace",
    icon: "i-codicon-remote text-[14px]",
    run: () =>
      addRemoteWorkspaceFromInput(
        quickInput,
        sshRpc,
        gateway,
        notifications,
        filePicker,
        workspaces,
        tabs,
      ),
  };
  inject(UiPrimarySidebarService).hooks.titleActions.use((panelId, next) =>
    panelId === "sessions" ? [action, ...next()] : next(),
  );
});

// @unocss-include
import { defineSetup, inject } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import { SshHarnessRpcContract } from "@harness/harness-ssh/contract";
import { RpcClientService } from "@harness/rpc";
import { UiCommandsService } from "@harness/ui-commands";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import FilesPanel from "./panels/FilesPanel.vue";
import SessionsPanel from "./panels/SessionsPanel.vue";
import { addRemoteWorkspaceFromInput } from "./remoteWorkspace.ts";
import { UiExplorerService } from "./service.ts";
import {
  createAddRemoteWorkspaceAction,
  createOpenFolderWorkspaceAction,
  createWorkspaceFromPicker,
  resolveWorkspacePrimaryView,
} from "./workspaceActions.ts";

export const useFilesRevealCommand = defineSetup(() => {
  const explorer = inject(UiExplorerService);
  inject(UiCommandsService).useCommand("files.reveal", (path: string) => explorer.revealFile(path));
});

export const useWorkspaceSecondarySidebar = defineSetup(() => {
  const workspaces = inject(UiWorkspaceService);
  inject(UiWorkbenchService).registerSecondarySource(() => workspaces.secondarySidebar());
});

export const useWorkspacePrimaryView = defineSetup(() => {
  const workbench = inject(UiWorkbenchService);
  const workspaces = inject(UiWorkspaceService);
  const launcher = inject(UiSessionLauncherService);
  workbench.usePrimary({
    id: "workspace",
    priority: 10,
    resolve: (target) => resolveWorkspacePrimaryView(target, workspaces, launcher, workbench),
  });
});

export const useFilesPanel = defineSetup(() => {
  inject(UiWorkbenchService).use({
    id: "harness.workspace",
    panels: [
      {
        id: "files",
        title: "Files",
        icon: "i-codicon-files",
        component: FilesPanel,
        location: "right",
        presentation: "view",
      },
    ],
  });
});

export const useCreateWorkspaceCommand = defineSetup(() => {
  const filePicker = inject(UiFilePickerService);
  const workbench = inject(UiWorkbenchService);
  const workspaces = inject(UiWorkspaceService);
  inject(UiCommandsService).useCommand(
    "create-workspace",
    () => createWorkspaceFromPicker(filePicker, workbench, workspaces),
    { title: "Create Workspace", icon: "i-codicon-folder-library" },
  );
});

export const useAddRemoteWorkspaceCommand = defineSetup(() => {
  const quickInput = inject(UiQuickInputService);
  const sshRpc = inject(RpcClientService).use(SshHarnessRpcContract);
  const gateway = inject(UiGatewayService);
  const notifications = inject(UiNotificationService);
  const filePicker = inject(UiFilePickerService);
  const workspaces = inject(UiWorkspaceService);
  const workbench = inject(UiWorkbenchService);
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
        workbench,
      ),
    { title: "Add Remote Workspace...", icon: "i-codicon-remote" },
  );
});

export const useSessionsPanelAddRemoteAction = defineSetup(() => {
  const action = createAddRemoteWorkspaceAction(
    inject(UiQuickInputService),
    inject(RpcClientService).use(SshHarnessRpcContract),
    inject(UiGatewayService),
    inject(UiNotificationService),
    inject(UiFilePickerService),
    inject(UiWorkspaceService),
    inject(UiWorkbenchService),
  );
  inject(UiWorkbenchService).hooks.panelTitleActions.use((panelId, next) =>
    panelId === "sessions" ? [action, ...next()] : next(),
  );
});

export const useSessionsPanelCreateWorkspaceAction = defineSetup(() => {
  const action = createOpenFolderWorkspaceAction(
    inject(UiFilePickerService),
    inject(UiWorkbenchService),
    inject(UiWorkspaceService),
  );
  inject(UiWorkbenchService).hooks.panelTitleActions.use((panelId, next) =>
    panelId === "sessions" ? [action, ...next()] : next(),
  );
});

export const useSessionsWorkbench = defineSetup(() => {
  inject(UiWorkbenchService).use({
    id: "harness.sessions",
    panels: [
      {
        id: "sessions",
        title: "Conversations",
        icon: "i-codicon-comment-discussion",
        component: SessionsPanel,
        location: "left",
        presentation: "view",
      },
    ],
  });
});

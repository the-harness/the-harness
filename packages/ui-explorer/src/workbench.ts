// @unocss-include
import { inject, useServices } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiGatewayService } from "@harness/gateway/ui";
import { SshHarnessRpcContract } from "@harness/harness-ssh/contract";
import { RpcClientService } from "@harness/rpc";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiWorkbenchService } from "@harness/ui-workbench";
import FilesPanel from "./panels/FilesPanel.vue";
import SessionsPanel from "./panels/SessionsPanel.vue";
import WorkspacePanel from "./panels/WorkspacePanel.vue";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { addRemoteWorkspaceFromInput } from "./remoteWorkspace.ts";
import { createWorkspaceFromPicker, openWorkspaceConfig } from "./workspaceActions.ts";
import { UiExplorerService } from "./service.ts";

export function useWorkspaceWorkbench(): void {
  useServices([UiExplorerService]);
  const explorer = inject(UiExplorerService);
  const commands = inject(UiCommandsService);
  commands.useCommand("files.reveal", (path: string) => explorer.revealFile(path));
  const workbench = inject(UiWorkbenchService);
  const workspaces = inject(UiWorkspaceService);
  const launcher = inject(UiSessionLauncherService);
  const filePicker = inject(UiFilePickerService);
  const quickInput = inject(UiQuickInputService);
  const sshRpc = inject(RpcClientService).use(SshHarnessRpcContract);
  const gateway = inject(UiGatewayService);
  const notifications = inject(UiNotificationService);
  workbench.registerSecondarySource(() => workspaces.secondarySidebar());
  workbench.usePrimary({
    id: "workspace",
    priority: 10,
    resolve: (target) => {
      if (target?.kind !== "workspace" || !target.id) return undefined;
      const workspace = workspaces.getWorkspace(target.id);
      if (!workspace) return undefined;
      return {
        title: workspace.name,
        icon: workspaces.getRemoteInfo(workspace.id)
          ? "i-codicon-vm-connect"
          : "i-codicon-folder-library",
        component: WorkspacePanel,
        titleActions: [
          {
            id: "workspace-new-session",
            title: "New conversation in workspace",
            icon: "i-codicon-add",
            run: () => { launcher.openDraft(workspace.id); },
          },
          {
            id: "workspace-duplicate",
            title: "Duplicate workspace",
            icon: "i-codicon-copy",
            run: () => {
              const copy = workspaces.duplicateWorkspace(workspace.id);
              if (copy) openWorkspaceConfig(workbench, workspaces, copy);
            },
          },
        ],
      };
    },
  });
  workbench.use({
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
  commands.useCommand(
    "create-workspace",
    () => createWorkspaceFromPicker(filePicker, workbench, workspaces),
    { title: "Create Workspace", icon: "i-codicon-folder-library" },
  );
  commands.useCommand(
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

  const remoteAnchor = workbench.hooks.panelTitleActions.use((panelId, next) => {
    if (panelId !== "sessions") return next();
    return [
      {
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
            workbench,
          ),
      },
      ...next(),
    ];
  });
  workbench.hooks.panelTitleActions.use(
    (panelId, next) => {
      if (panelId !== "sessions") return next();
      return [
        {
          id: "open-folder-as-workspace",
          title: "Create workspace",
          icon: "i-codicon-new-folder text-[14px]",
          run: () => createWorkspaceFromPicker(filePicker, workbench, workspaces),
        },
        ...next(),
      ];
    },
    { after: remoteAnchor },
  );
}

export function useSessionsWorkbench(): void {
  const workbench = inject(UiWorkbenchService);
  workbench.use({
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
}

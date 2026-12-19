import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import type { OsFsPath } from "@harness/fs";
import type { UiGatewayService } from "@harness/gateway/ui";
import type { SshConfigHost } from "@harness/harness-ssh/contract";
import { SshHarnessRpcContract } from "@harness/harness-ssh/contract";
import type { RpcClient } from "@harness/rpc";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import type { UiTabsService } from "@harness/ui-tabs";
import {
  WorkspaceStateSyncContract,
  type UiWorkspaceService,
  type Workspace,
} from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { createApp, h, shallowRef } from "vue";
import { addRemoteWorkspaceFromInput } from "../../../packages/harness-ssh/src/ui/remoteWorkspace.ts";
import "virtual:uno.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  RpcClientService,
  UiFilePickerService,
  UiQuickInputService,
  UiNotificationService,
]);

createApp({
  setup() {
    provideScope(scope);
    return () => [h(QuickInputModal), h(FilePickerHost)];
  },
}).mount("#app");

const configHosts: SshConfigHost[] = [
  {
    alias: "existing-box",
    hostName: "10.0.0.10",
    user: "deploy",
    port: 22,
  },
];
const harnesses = shallowRef<
  Array<{
    harnessId: string;
    name: string;
    kind: string;
    location?: string;
    status?: "connected" | "disconnected";
  }>
>([]);
const workspaceItems = shallowRef<Workspace[]>([]);

const mockSshRpc = {
  async listConfigHosts() {
    return [...configHosts];
  },
  async addConfigHost(entry: SshConfigHost) {
    configHosts.push(entry);
  },
  async add(input: { name: string; host: string }) {
    const harnessId = `ssh-${harnesses.value.length + 1}`;
    harnesses.value = [
      ...harnesses.value,
      {
        harnessId,
        name: input.name,
        kind: "ssh",
        location: input.host,
        status: "disconnected",
      },
    ];
    return { harnessId };
  },
};

const rpcProxy = {
  use(contract: unknown) {
    if (contract === SshHarnessRpcContract) return mockSshRpc;
    return scope.get(RpcClientService).use(contract as never);
  },
} as unknown as RpcClientService;

const remoteScopeProxy = {
  get(token: unknown) {
    if (token === RpcClientService) return scope.get(RpcClientService);
    if (token === StateSyncClientService) {
      return {
        use(contract: unknown) {
          if (contract === WorkspaceStateSyncContract) {
            return {
              items: {
                synced: true,
                get items() {
                  return workspaceItems.value;
                },
                push(item: Workspace) {
                  workspaceItems.value = [...workspaceItems.value, item];
                },
              },
            };
          }
          throw new Error("Unexpected state sync contract");
        },
      };
    }
    throw new Error("Unexpected service token");
  },
};

const mockGateway = {
  harnesses,
  async connect(harnessId: string) {
    harnesses.value = harnesses.value.map((item) =>
      item.harnessId === harnessId ? { ...item, status: "connected" } : item,
    );
  },
  scope() {
    return remoteScopeProxy;
  },
} as unknown as UiGatewayService;

const mockWorkspaces = {
  activeWorkspaceId: shallowRef("default"),
  async createRemoteWorkspace(
    _harnessId: string,
    options: { name?: string; folders: readonly OsFsPath[] },
  ) {
    const ws: Workspace = {
      id: brand<WorkspaceId>(`remote-${workspaceItems.value.length + 1}`),
      name: options.name ?? "Remote workspace",
      executors: [{ folders: [...options.folders] }],
    };
    workspaceItems.value = [...workspaceItems.value, ws];
    return ws;
  },
} as unknown as UiWorkspaceService;

const mockTabs = {
  openPrimary() {},
} as unknown as UiTabsService;

export async function runAddRemoteWorkspace(): Promise<void> {
  await addRemoteWorkspaceFromInput(
    scope.get(UiQuickInputService),
    mockSshRpc as unknown as RpcClient<typeof SshHarnessRpcContract>,
    mockGateway,
    scope.get(UiNotificationService),
    scope.get(UiFilePickerService),
    mockWorkspaces,
    mockTabs,
  );
}

export function getState() {
  return {
    configHosts: [...configHosts],
    harnesses: [...harnesses.value],
    workspaces: workspaceItems.value.map((workspace) => ({
      ...workspace,
      folders: workspace.executors.flatMap((exec) => exec.folders).map((folder) => folder.path),
    })),
  };
}

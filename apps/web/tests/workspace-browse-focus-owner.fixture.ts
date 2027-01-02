import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityRpcContract } from "@harness/harness-identity/contract";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import { WorkspacePanel } from "@harness/ui-workspace-settings";
import { UiWorkspaceManagerService, workspaceFolders as getWorkspaceFolders } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { createApp, h } from "vue";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  RpcClientService,
  StateSyncClientService,
  StreamClientService,
  UiFilePickerService,
  UiSessionManagerService,
  UiSessionDigestService,
  UiStorageService,
  UiWorkspaceManagerService,
]);
await scope.ready();
const workspace = scope.get(UiWorkspaceManagerService);
const { harnessId } = await scope.run(() =>
  scope.get(RpcClientService).use(HarnessIdentityRpcContract).get(undefined),
);
const toOsPath = (raw: string) =>
  OsFsPath.create({
    harnessId: harnessId as HarnessId,
    path: raw,
  });

createApp({
  setup() {
    provideScope(scope);
    return () => h("main", [h(WorkspacePanel), h(FilePickerHost)]);
  },
}).mount("#app");

export async function createWorkspace(folders: readonly string[]): Promise<string> {
  while (!workspace.synced.value) await new Promise((resolve) => setTimeout(resolve, 20));
  return workspace.createWorkspace({
    name: "Workspace folder editing",
    folders: folders.map(toOsPath),
  }).id;
}

export function selectWorkspace(id: string): void {
  workspace.activeWorkspaceId.value = brand<WorkspaceId>(id);
}

export function workspaceFolders(id: string): readonly string[] | undefined {
  const ws = workspace.getWorkspace(brand<WorkspaceId>(id));
  return ws ? getWorkspaceFolders(ws).map((folder) => folder.path) : undefined;
}

export function removeWorkspace(id: string): void {
  const workspaceId = brand<WorkspaceId>(id);
  if (workspace.activeWorkspaceId.value === workspaceId) {
    workspace.activeWorkspaceId.value = brand<WorkspaceId>("");
  }
  workspace.removeWorkspace(workspaceId);
}

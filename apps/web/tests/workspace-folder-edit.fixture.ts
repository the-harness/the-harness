import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { WorkspacePanel } from "@harness/ui-explorer";
import { UiWorkspaceService, type WorkspaceId } from "@harness/ui-workspace";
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
  UiSessionsService,
  UiStorageService,
  UiWorkspaceService,
]);
await scope.ready();
const workspace = scope.get(UiWorkspaceService);

createApp({
  setup() {
    provideScope(scope);
    return () => h(WorkspacePanel);
  },
}).mount("#app");

export async function createWorkspace(folders: readonly string[]): Promise<string> {
  while (!workspace.synced.value) await new Promise((resolve) => setTimeout(resolve, 20));
  return workspace.createWorkspace({ name: "Workspace folder editing", folders }).id;
}

export function selectWorkspace(id: string): void {
  workspace.activeWorkspaceId.value = brand<WorkspaceId>(id);
}

export function workspaceFolders(id: string): readonly string[] | undefined {
  return workspace.getWorkspace(brand<WorkspaceId>(id))?.folders;
}

export function workspaceName(id: string): string | undefined {
  return workspace.getWorkspace(brand<WorkspaceId>(id))?.name;
}

export function removeWorkspace(id: string): void {
  const workspaceId = brand<WorkspaceId>(id);
  if (workspace.activeWorkspaceId.value === workspaceId) {
    workspace.activeWorkspaceId.value = brand<WorkspaceId>("");
  }
  workspace.removeWorkspace(workspaceId);
}

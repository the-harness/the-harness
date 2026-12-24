import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportPayload } from "@harness/transport";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { SessionsStateSyncContract, UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import {
  UiWorkspaceManagerService,
  UiWorkspaceService,
  WorkspaceStateSyncContract,
  type Workspace,
} from "@harness/ui-workspace";
import { shallowReactive } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";

const LOCAL_HARNESS = "local" as HarnessId;
const toOsPath = (raw: string) =>
  OsFsPath.create({ harnessId: LOCAL_HARNESS, path: raw });

const localSessions = new LocalSessionCatalog();

class LocalTransport extends TransportClient {
  override async call(rawPath: string, body?: TransportPayload): Promise<TransportPayload | void> {
    const path = rawPath;
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    switch (path) {
      case "rpc:workspaceBrowse.readDir":
        return JSON.stringify({ ok: true, value: { entries: [], truncated: false } });
      default:
        throw new Error(`Unexpected request: ${path}`);
    }
  }

  override async *stream(): AsyncIterable<string> {}
}

class LocalCatalogs extends StateSyncClientService {
  private readonly workspaces = { items: shallowReactive<Workspace[]>([]) };

  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: localSessions } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === WorkspaceStateSyncContract.namespace) {
      return { items: this.workspaces } as unknown as StateSyncClient<T>;
    }
    return super.use(contract);
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, LocalTransport],
  RpcClientService,
  StreamClientService,
  [StateSyncClientService, LocalCatalogs],
  UiStorageService,
  UiWorkspaceManagerService,
  UiSessionManagerService,
  UiSessionDigestService,
]);

export function addRoot(root: string) {
  const manager = scope.get(UiWorkspaceManagerService);
  const path = toOsPath(root);
  const current = manager.currentWorkspace.value;
  if (current) manager.scope(current.id).get(UiWorkspaceService).addFolder(path);
  else manager.openFolder(path);
}

export function removeRoot(root: string) {
  const manager = scope.get(UiWorkspaceManagerService);
  const current = manager.currentWorkspace.value;
  if (current) manager.scope(current.id).get(UiWorkspaceService).removeFolder(toOsPath(root));
}

export function readState() {
  const workspace = scope.get(UiWorkspaceManagerService);
  return {
    activeRoots: workspace.activeRoots.value.map((root) => root.path),
    workspaces: workspace.workspaces.value.map((item) =>
      item.executors.flatMap((exec) => exec.folders).map((folder) => folder.path),
    ),
    sessions: scope.get(UiSessionManagerService).sessions.value.length,
  };
}

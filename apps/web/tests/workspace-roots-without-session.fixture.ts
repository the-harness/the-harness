import { createDescriptor, Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { extractScopedPath, TransportClient, type TransportPayload } from "@harness/transport";
import { SessionsStateSyncContract, UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import {
  UiWorkspaceService,
  WorkspaceStateSyncContract,
  type Workspace,
} from "@harness/ui-workspace";
import { shallowReactive } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";

const localSessions = new LocalSessionCatalog();

class LocalTransport extends TransportClient {
  override async call(rawPath: string, body?: TransportPayload): Promise<TransportPayload | void> {
    const { path } = extractScopedPath([], rawPath);
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    switch (path) {
      case "rpc:workspace.browseRoot":
        return JSON.stringify({ root: "/" });
      case "rpc:workspace.readDir":
        return JSON.stringify({ entries: [], truncated: false });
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
  UiWorkspaceService,
  UiSessionsService,
]);

export function addRoot(root: string) {
  scope.get(UiWorkspaceService).addRoot(root);
}

export function removeRoot(root: string) {
  scope.get(UiWorkspaceService).removeRoot(root);
}

export function readState() {
  const workspace = scope.get(UiWorkspaceService);
  return {
    activeRoots: workspace.activeRoots.value,
    workspaces: workspace.workspaces.value.map((item) => item.folders),
    sessions: scope.get(UiSessionsService).sessions.value.length,
  };
}

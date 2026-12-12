import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { RpcClientService, type RpcClient, type RpcContract, type RpcEndpoints } from "@harness/rpc";
import { StateSyncClientService, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { WorkspacePanel } from "@harness/ui-explorer";
import { UiWorkspaceService, type WorkspaceId } from "@harness/ui-workspace";
import { createApp, h, shallowReactive } from "vue";
import "../src/style.css";

class LocalCatalogs extends StateSyncClientService {
  private readonly catalogs = new Map<string, unknown>();
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (!this.catalogs.has(contract.namespace)) {
      this.catalogs.set(contract.namespace, { items: { items: shallowReactive([]) } });
    }
    return this.catalogs.get(contract.namespace) as StateSyncClient<T>;
  }
}
class LocalRpc extends RpcClientService {
  override use<T extends RpcEndpoints>(contract: RpcContract<T>): RpcClient<T> {
    if (contract.namespace === "workspace") return {
      browseRoot: async () => ({ root: "/workspace" }),
      readDir: async () => ({ entries: [], truncated: false }),
    } as unknown as RpcClient<T>;
    return super.use(contract);
  }
}
class LocalTransport extends TransportClient {
  override async call(route: string): Promise<never> { throw new Error(`Unexpected call: ${route}`); }
  override async *stream() {}
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, LocalTransport], [RpcClientService, LocalRpc],
  [StateSyncClientService, LocalCatalogs], StreamClientService, UiFilePickerService,
  UiSessionsService, UiStorageService, UiWorkspaceService,
]);
await scope.ready();
const workspace = scope.get(UiWorkspaceService);
createApp({ setup() { provideScope(scope); return () => h(WorkspacePanel); } }).mount("#app");
export function createWorkspace(folders: readonly string[]): string {
  return workspace.createWorkspace({ name: "Workspace folder editing", folders }).id;
}
export function removeWorkspace(id: string): void {
  workspace.removeWorkspace(brand<WorkspaceId>(id));
}

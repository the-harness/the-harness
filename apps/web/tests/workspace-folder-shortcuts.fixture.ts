import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService, type RpcClient, type RpcContract, type RpcEndpoints } from "@harness/rpc";
import { StateSyncClientService, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import { WorkspacePanel } from "@harness/ui-workspace-settings";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { createApp, h, shallowReactive } from "vue";
import "../src/style.css";

const toOsPath = (raw: string) =>
  OsFsPath.create({
    harnessId: "local" as HarnessId,
    path: raw,
  });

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
    if (contract.namespace === "workspaceBrowse") return {
      readDir: async () => ({ ok: true, value: { entries: [], truncated: false } }),
      searchFiles: async () => ({ ok: true, value: { items: [], truncated: false } }),
      setSessionRoots: async () => undefined,
    } as unknown as RpcClient<T>;
    if (contract.namespace === "file-picker") return {
      list: async (options?: { path?: string }) => {
        const path = options?.path || "/workspace";
        return {
          path: toOsPath(path),
          home: toOsPath("/home/test"),
          parent: toOsPath("/"),
          separator: "/",
          entries: [],
          truncated: false,
        };
      },
      createDirectory: async ({ parentPath, name }: { parentPath: string; name: string }) => ({
        path: toOsPath(`${parentPath}/${name}`),
      }),
      resolveSavePath: async ({ directory, name }: { directory: string; name: string }) => ({
        path: toOsPath(`${directory}/${name}`),
        exists: false,
      }),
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
  UiSessionManagerService, UiSessionDigestService, UiStorageService, UiWorkspaceManagerService,
]);
await scope.ready();
const workspace = scope.get(UiWorkspaceManagerService);
createApp({ setup() { provideScope(scope); return () => [h(WorkspacePanel), h(FilePickerHost)]; } }).mount("#app");
export function createWorkspace(folders: readonly string[]): string {
  return workspace.createWorkspace({
    name: "Workspace folder editing",
    folders: folders.map(toOsPath),
  }).id;
}
export function removeWorkspace(id: string): void {
  workspace.removeWorkspace(brand<WorkspaceId>(id));
}

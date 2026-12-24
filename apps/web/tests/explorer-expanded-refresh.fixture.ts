import { mountExplorerPanel } from "./mount-explorer.ts";
import { createDescriptor, Scope } from "@harness/di";
import { FsService, OsFsPath } from "@harness/fs";
import { wireDirectRpcFsFixture } from "./fs-fixture-helper.ts";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportPayload } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { UiConfigService } from "@harness/config/ui";
import { UiEditorService } from "@harness/ui-editor";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { SessionsStateSyncContract, UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { workbenchServices } from "./workbench.fixture.ts";
import {
  UiWorkspaceManagerService,
  WorkspaceStateSyncContract,
  type Workspace,
} from "@harness/ui-workspace";
import { shallowReactive } from "vue";
import "virtual:uno.css";
import "../src/style.css";

class ExplorerTransport extends WebTransportClient {
  override async *stream(path: string, body?: TransportPayload, signal?: AbortSignal) {
    if (path !== "stream:fs.watch") {
      yield* super.stream(path, body, signal);
    } else if (signal && !signal.aborted) {
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
  }
}

class ExplorerCatalogs extends StateSyncClientService {
  private readonly workspaces = { items: shallowReactive<Workspace[]>([]), synced: true };

  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: { items: [] } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === "session-digest") {
      return { digests: { items: new Map() } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === WorkspaceStateSyncContract.namespace) {
      return { items: this.workspaces } as unknown as StateSyncClient<T>;
    }
    throw new Error(`Unexpected catalog: ${contract.namespace}`);
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection,
  [TransportClient, ExplorerTransport],
  RpcClientService,
  StreamClientService,
  [StateSyncClientService, ExplorerCatalogs],
  UiStorageService,
  UiSessionManagerService,
  UiSessionDigestService,
  UiWorkspaceManagerService,
  UiFileIconsService,
  UiFilePickerService,
  UiTabsService,
  ...workbenchServices,
  UiConfigService,
  createDescriptor(FsService, { allowFallbackForwarding: true }),
  UiEditorService,
  UiNotificationService,
]);
await scope.ready();
const harnessIdReady = wireDirectRpcFsFixture(scope, scope.get(UiEditorService));

export async function mountExplorer(root: string): Promise<void> {
  const harnessId = await harnessIdReady;
  const rootPath = OsFsPath.create({ harnessId, path: root });
  const workspace = scope.get(UiWorkspaceManagerService);
  await workspace.getRoot(rootPath).loadDir();
  workspace.createWorkspace({ folders: [rootPath] });
  await mountExplorerPanel(scope, { host: NotificationCenter });
}

export function mountFilesPicker(): Promise<void> {
  scope.get(UiWorkspaceManagerService).createWorkspace({});
  return mountExplorerPanel(scope, { host: FilePickerHost });
}

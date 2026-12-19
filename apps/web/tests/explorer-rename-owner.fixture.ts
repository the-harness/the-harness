import { brand } from "@harness/brand";
import { FilesPanel, UiExplorerService } from "@harness/ui-explorer";
import { useSessionWorkspaceRoots } from "@harness/ui-chat-workbench/workbench";
import { createDescriptor, Scope } from "@harness/di";
import { FsService, OsFsPath } from "@harness/fs";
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
import { UiConfigService } from "@harness/ui-config";
import { provideScope } from "@harness/ui-di";
import { UiEditorService } from "@harness/ui-editor";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import {
  SessionsStateSyncContract,
  UiSessionManagerService,
  type SessionId,
} from "@harness/session-manager/ui";
import { createTestSession } from "./local-session-catalog.ts";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { workbenchServices } from "./workbench.fixture.ts";
import {
  UiWorkspaceService,
  WorkspaceStateSyncContract,
  type Workspace,
} from "@harness/ui-workspace";
import { createApp, h, shallowReactive } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
import { wireDirectRpcFsFixture } from "./fs-fixture-helper.ts";
import "virtual:uno.css";
import "../src/style.css";

const started = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
const localSessions = new LocalSessionCatalog();

class ExplorerTransport extends WebTransportClient {
  override async call(
    path: string,
    body?: TransportPayload,
    signal?: AbortSignal,
  ): Promise<TransportPayload | void> {
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    if (path === "rpc:workspace.renamePath" || path === "rpc:fs.rename") {
      started.resolve();
      await release.promise;
    }
    return super.call(path, body, signal);
  }
}

class ExplorerCatalogs extends StateSyncClientService {
  private readonly workspaces = { items: shallowReactive<Workspace[]>([]) };

  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: localSessions } as unknown as StateSyncClient<T>;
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
  UiWorkspaceService,
  UiExplorerService,
  UiFileIconsService,
  UiFilePickerService,
  UiTabsService,
  ...workbenchServices,
  UiConfigService,
  createDescriptor(FsService, { allowFallbackForwarding: true }),
  UiEditorService,
  UiNotificationService,
]);
scope.setup(() => {
  useSessionWorkspaceRoots();
});
const fsReady = wireDirectRpcFsFixture(scope, scope.get(UiEditorService));

export async function mountExplorer(root: string): Promise<{ first: string; second: string }> {
  const harnessId = await fsReady;
  const rootPath = OsFsPath.create({ harnessId, path: root });
  const workspaces = scope.get(UiWorkspaceService);
  const firstWorkspace = workspaces.createWorkspace({ folders: [rootPath] });
  const secondWorkspace = workspaces.createWorkspace({ folders: [rootPath] });
  const first = createTestSession(scope, firstWorkspace.id);
  const second = createTestSession(scope, secondWorkspace.id);
  selectSession(first);
  const container = document.body.appendChild(document.createElement("div"));
  container.style.cssText = "width:500px;height:500px";
  createApp({
    setup() {
      provideScope(scope);
      return () => h(FilesPanel);
    },
  }).mount(container);
  return { first, second };
}

export function isDocumentLoaded(path: string): boolean {
  const editor = scope.get(UiEditorService);
  const doc = [...editor.documents.values()].find(
    (item) => item.key === path || item.displayPath === path,
  );
  return doc !== undefined && !doc.loading && !doc.error;
}

export function selectSession(id: string): void {
  const sessions = scope.get(UiSessionManagerService);
  sessions.activeId.value = brand<SessionId>(id);
  scope.get(UiWorkspaceService).activeWorkspaceId.value = scope
    .get(UiSessionDigestService)
    .workspaceId(sessions.current.value!.id);
}

export async function switchWhileRenaming(id: string): Promise<void> {
  await started.promise;
  selectSession(id);
}

export function finishRename(): void {
  release.resolve();
}

import { brand } from "@harness/brand";
import { FilesPanel } from "@harness/ui-explorer";
import { Scope } from "@harness/di";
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
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import {
  SessionsStateSyncContract,
  UiSessionsService,
  type SessionId,
} from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import {
  UiWorkspaceService,
  WorkspaceStateSyncContract,
  type Workspace,
} from "@harness/ui-workspace";
import { createApp, h, shallowReactive } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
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
    if (path === "rpc:workspace.renamePath") {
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
  UiSessionsService,
  UiWorkspaceService,
  UiFilePickerService,
  UiTabsService,
  UiWorkbenchService,
  UiConfigService,
  UiEditorService,
  UiNotificationService,
]);

export function mountExplorer(root: string): { first: string; second: string } {
  const workspaces = scope.get(UiWorkspaceService);
  const firstWorkspace = workspaces.createWorkspace({ folders: [root] });
  const secondWorkspace = workspaces.createWorkspace({ folders: [root] });
  const sessions = scope.get(UiSessionsService);
  const first = sessions.newSession(firstWorkspace.id);
  const second = sessions.newSession(secondWorkspace.id);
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
  const doc = scope.get(UiEditorService).getDocument(path);
  return doc !== undefined && !doc.loading && !doc.error;
}

export function selectSession(id: string): void {
  const sessions = scope.get(UiSessionsService);
  sessions.activeId.value = brand<SessionId>(id);
  scope.get(UiWorkspaceService).activeWorkspaceId.value = sessions.current.value!.workspaceId;
}

export async function switchWhileRenaming(id: string): Promise<void> {
  await started.promise;
  selectSession(id);
}

export function finishRename(): void {
  release.resolve();
}

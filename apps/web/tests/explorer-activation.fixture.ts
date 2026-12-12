import { brand } from "@harness/brand";
import FilesPanel from "../../../packages/ui-explorer/src/panels/FilesPanel.vue";
import { createRootScope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportPayload, type TransportCallOptions } from "@harness/transport";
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
const finished = Promise.withResolvers<void>();
let failCreate = false;
const localSessions = new LocalSessionCatalog();
let firstWorkspaceId: string;
const directories = new Map<string, string[]>();
function directory(root: string, relativePath: string) {
  return `${root}::${relativePath}`;
}

class ExplorerTransport extends WebTransportClient {
  override async call(
    path: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    const body = options?.body;
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    if (path === "rpc:workspace.readDir") {
      const { root, relativePath = "" } = parsed;
      return JSON.stringify({ entries: (directories.get(directory(root, relativePath)) ?? []).map((name) => ({
        name, path: `${root}/${relativePath ? relativePath + "/" : ""}${name}`,
        relativePath: relativePath ? `${relativePath}/${name}` : name,
        type: name.endsWith(".txt") ? "file" : "directory", size: 0, mtimeMs: 1,
      })), truncated: false });
    }
    if (path === "rpc:workspace.readFile") {
      return JSON.stringify({ path: `${parsed.root}/${parsed.relativePath}`, content: "", encoding: "utf-8", mtimeMs: 1, size: 0, binary: false, tooLarge: false });
    }
    if (path === "rpc:workspace.createFile" || path === "rpc:workspace.createDir") {
      started.resolve();
      await release.promise;
      try {
        if (failCreate) throw new Error("Delayed create failed");
        const { root, relativePath } = parsed;
        const parts = relativePath.split("/");
        parts.forEach((name: string, index: number) => {
          const key = directory(root, parts.slice(0, index).join("/"));
          const names = directories.get(key) ?? [];
          if (!names.includes(name)) directories.set(key, [...names, name]);
        });
        return JSON.stringify({ path: `${root}/${relativePath}`, mtimeMs: 1 });
      } finally { finished.resolve(); }
    }
    return super.call(path, options);
  }
}

class ExplorerCatalogs extends StateSyncClientService {
  private readonly workspaces = { items: shallowReactive<Workspace[]>([]) };

  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === "session-digest") {
      return { digests: { synced: true, items: localSessions.digests } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: localSessions } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === WorkspaceStateSyncContract.namespace) {
      return { items: this.workspaces } as unknown as StateSyncClient<T>;
    }
    throw new Error(`Unexpected catalog: ${contract.namespace}`);
  }
}

const scope = createRootScope();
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

export async function mountExplorer(root: string): Promise<{ first: string; second: string }> {
  await scope.ready();
  const workspaces = scope.get(UiWorkspaceService);
  const firstWorkspace = workspaces.createWorkspace({ folders: [root] });
  firstWorkspaceId = firstWorkspace.id;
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

export function selectSession(id: string): void {
  const sessions = scope.get(UiSessionsService);
  sessions.activeId.value = brand<SessionId>(id);
  scope.get(UiWorkspaceService).activeWorkspaceId.value = sessions.current.value!.workspaceId;
}

export async function switchWhileCreating(id: string): Promise<void> {
  await started.promise;
  selectSession(id);
}

export async function finishCreate(fail: boolean): Promise<void> {
  failCreate = fail;
  release.resolve();
  await finished.promise;
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

export function addFolder(root: string): void {
  const workspace = scope.get(UiWorkspaceService);
  directories.set(directory(root, ""), ["added.txt"]);
  workspace.addFolder(firstWorkspaceId, root);
}

export function uiState() {
  return {
    tabs: scope.get(UiTabsService).tabs.size,
    errors: scope.get(UiNotificationService).prompts.value.map((prompt) => prompt.message),
  };
}

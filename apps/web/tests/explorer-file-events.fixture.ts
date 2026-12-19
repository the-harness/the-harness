import { brand } from "@harness/brand";
import { subscribeFileOperations } from "../../../packages/vscode-ext-host/src/client-file-operations.ts";
import { FilesPanel, UiExplorerService } from "@harness/ui-explorer";
import { Scope } from "@harness/di";
import { FsService, OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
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
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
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
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { createApp, Fragment, h, shallowReactive } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

const LOCAL_HARNESS = "local" as HarnessId;
const toOsPath = (raw: string) =>
  OsFsPath.create({
    harnessId: LOCAL_HARNESS,
    path: raw,
  });

const localSessions = new LocalSessionCatalog();

async function callFixtureRpc(path: string, input: unknown): Promise<any> {
  const response = await fetch("/explorer-file-events/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, input }),
  });
  const result = await response.json();
  if (result.error) throw new Error(result.error);
  return result.value;
}

class ExplorerTransport extends WebTransportClient {
  override async call(
    path: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    const parsed = typeof options?.body === "string" ? JSON.parse(options.body) : undefined;
    if (localSessions.request(path, parsed)) return;
    const value = await callFixtureRpc(path, parsed);
    return value === undefined ? undefined : JSON.stringify(value);
  }
  override async *stream(_path: string, options?: TransportCallOptions) {
    const signal = options?.signal;
    if (signal && !signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
  }
}

class ExplorerCatalogs extends StateSyncClientService {
  private readonly workspaces = { items: shallowReactive<Workspace[]>([]) };

  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: localSessions } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === "session-digest") {
      return { digests: { items: localSessions.digests, synced: true } } as unknown as StateSyncClient<T>;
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
  FsService,
  UiEditorService,
  UiNotificationService,
]);
scope.setup(() => {
  scope.get(FsService).useProvider({
    type: OsFsPath,
    capabilities: () => ({ read: true, write: true, watch: false, listDir: true }),
    stat: async (path) => await callFixtureRpc("rpc:fs.stat", { path: path.path }),
    read: async (path) => {
      const res = await callFixtureRpc("rpc:fs.read", { path: path.path });
      return { ...res, bytes: new Uint8Array(res.bytes) };
    },
    write: async (path, bytes, options) => {
      return await callFixtureRpc("rpc:fs.write", {
        path: path.path,
        bytes: [...bytes],
        create: options?.create,
        overwrite: options?.overwrite,
      });
    },
    mkdir: async (path) => {
      await callFixtureRpc("rpc:fs.mkdir", { path: path.path });
    },
    rename: async (from, to) => {
      const res = await callFixtureRpc("rpc:fs.rename", { from: from.path, to: to.path });
      return { path: toOsPath(res.path), version: res.version };
    },
    delete: async (path, options) => {
      return await callFixtureRpc("rpc:fs.delete", {
        path: path.path,
        recursive: options?.recursive,
      });
    },
  });
});

export async function mountExplorer(root: string) {
  await scope.ready();
  const rootPath = toOsPath(root);
  const workspace = scope.get(UiWorkspaceService);
  const first = createOwner(root);
  const second = createOwner(root);
  selectOwner(first);
  const hosts = new Map([first, second].map((id, index) => [
    `workspace:${JSON.stringify([id, [rootPath.key]])}`,
    { client: { emit: async (command: string, payload: unknown) => {
      await fetch("/explorer-file-events/event", {method: "POST", body: JSON.stringify({host: index, command, payload})});
    }} },
  ]));
  subscribeFileOperations(workspace, hosts, () => LOCAL_HARNESS);
  await workspace.getRoot(rootPath).loadDir();
  createApp({ setup() { provideScope(scope); return () => h(Fragment, [h(FilesPanel), h(NotificationCenter)]); } }).mount("#app");
  return {first, second};
}
const sessions = new Map<string, SessionId>();

let pending: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void>; finished: PromiseWithResolvers<void> } | undefined;

export function createOwner(root: string): string {
  const workspace = scope.get(UiWorkspaceService);
  const owner = workspace.createWorkspace({ folders: [toOsPath(root)] });
  sessions.set(owner.id, createTestSession(scope, owner.id));
  workspace.activeWorkspaceId.value = owner.id;
  return owner.id;
}

export function selectOwner(id: string): void {
  scope.get(UiSessionManagerService).activeId.value = sessions.get(id)!;
  scope.get(UiWorkspaceService).activeWorkspaceId.value = brand<WorkspaceId>(id);
}

const methodMap = {
  createFile: "write",
  createDir: "mkdir",
  renamePath: "rename",
  deletePath: "delete",
} as const;

export function holdNext(_root: string, method: "createFile" | "createDir" | "renamePath" | "deletePath"): void {
  const fs = scope.get(FsService);
  const fsMethod = methodMap[method];
  const original = (fs[fsMethod] as (...args: unknown[]) => unknown).bind(fs);
  pending = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>(), finished: Promise.withResolvers<void>() };
  const gate = pending;
  Object.defineProperty(fs, fsMethod, {
    configurable: true,
    value: async (...args: unknown[]) => {
      delete (fs as unknown as Record<string, unknown>)[fsMethod];
      gate.started.resolve();
      await gate.release.promise;
      try { return await original(...args); }
      finally { gate.finished.resolve(); }
    },
  });
}

export async function switchWhilePending(id: string): Promise<void> {
  await pending!.started.promise;
  selectOwner(id);
}

export async function finish(): Promise<void> {
  pending!.release.resolve();
  await pending!.finished.promise;
}

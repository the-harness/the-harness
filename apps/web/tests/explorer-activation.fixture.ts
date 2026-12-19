import { brand } from "@harness/brand";
import { FilesPanel, UiExplorerService } from "@harness/ui-explorer";
import { Scope } from "@harness/di";
import { FsError, FsPermissionError, FsService, OsFsPath } from "@harness/fs";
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
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { serializeValue } from "@harness/variants";
import { createApp, h, shallowReactive } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

const started = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
const finished = Promise.withResolvers<void>();
let failCreate = false;
const localSessions = new LocalSessionCatalog();
let firstWorkspaceId: WorkspaceId;
const directories = new Map<string, string[]>();
const knownRoots = new Set<string>();
function directory(root: string, relativePath: string) {
  return `${root}::${relativePath}`;
}
const toOsPath = (raw: string) =>
  OsFsPath.create({
    harnessId: "local" as HarnessId,
    path: raw,
  });

function splitRootAndRelative(fullPath: string): { root: string; relativePath: string } {
  const sorted = [...knownRoots].sort((a, b) => b.length - a.length);
  for (const root of sorted) {
    if (fullPath === root) return { root, relativePath: "" };
    if (fullPath.startsWith(`${root}/`)) return { root, relativePath: fullPath.slice(root.length + 1) };
  }
  return { root: "/", relativePath: fullPath.replace(/^\/+/, "") };
}

class ExplorerTransport extends WebTransportClient {
  override async call(
    path: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    const body = options?.body;
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    if (path === "rpc:workspaceBrowse.readDir") {
      const root: string = parsed.root?.path ?? "";
      const dirPath: string = parsed.dir?.path ?? root;
      const relativePath = dirPath === root ? "" : dirPath.slice(root.length + 1);
      return JSON.stringify(
        serializeValue({
          ok: true,
          value: {
            entries: (directories.get(directory(root, relativePath)) ?? []).map((name) => ({
              name,
              path: toOsPath(`${root}/${relativePath ? relativePath + "/" : ""}${name}`),
              relativePath: relativePath ? `${relativePath}/${name}` : name,
              type: name.endsWith(".txt") ? "file" : "directory",
              size: 0,
              mtimeMs: 1,
            })),
            truncated: false,
          },
        }),
      );
    }
    if (path === "rpc:workspaceBrowse.setSessionRoots") return;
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
  const createEntry = async (target: OsFsPath) => {
    started.resolve();
    await release.promise;
    try {
      if (failCreate) {
        throw new FsError(FsPermissionError.create({ path: target }), "Delayed create failed");
      }
      const { root, relativePath } = splitRootAndRelative(target.path);
      const parts = relativePath.split("/").filter(Boolean);
      parts.forEach((segment, index) => {
        const key = directory(root, parts.slice(0, index).join("/"));
        const names = directories.get(key) ?? [];
        if (!names.includes(segment)) directories.set(key, [...names, segment]);
      });
    } finally {
      finished.resolve();
    }
  };
  scope.get(FsService).useProvider({
    type: OsFsPath,
    capabilities: () => ({ read: true, write: true, watch: false, listDir: true }),
    stat: async () => ({ type: "file", size: 0, mtimeMs: 1 }),
    read: async () => ({ bytes: new Uint8Array(0), size: 0, mtimeMs: 1, tooLarge: false }),
    write: async (target, bytes) => {
      await createEntry(target);
      return { size: bytes.byteLength, mtimeMs: 1 };
    },
    mkdir: async (target) => {
      await createEntry(target);
    },
  });
});

export async function mountExplorer(root: string): Promise<{ first: string; second: string }> {
  await scope.ready();
  knownRoots.add(root);
  const rootPath = toOsPath(root);
  const workspaces = scope.get(UiWorkspaceService);
  const firstWorkspace = workspaces.createWorkspace({ folders: [rootPath] });
  firstWorkspaceId = firstWorkspace.id;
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

export function selectSession(id: string): void {
  const sessions = scope.get(UiSessionManagerService);
  sessions.activeId.value = brand<SessionId>(id);
  scope.get(UiWorkspaceService).activeWorkspaceId.value = scope
    .get(UiSessionDigestService)
    .workspaceId(sessions.current.value!.id);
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
  knownRoots.add(root);
  const workspace = scope.get(UiWorkspaceService);
  directories.set(directory(root, ""), ["added.txt"]);
  workspace.addFolder(firstWorkspaceId, toOsPath(root));
}

export function uiState() {
  return {
    tabs: scope.get(UiTabsService).tabs.size,
    errors: scope.get(UiNotificationService).prompts.value.map((prompt) => prompt.message),
  };
}

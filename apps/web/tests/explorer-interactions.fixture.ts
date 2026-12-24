import { mountExplorerPanel } from "./mount-explorer.ts";
import { createDescriptor, Scope } from "@harness/di";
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
import { UiConfigService } from "@harness/config/ui";
import { UiEditorService } from "@harness/ui-editor";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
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
import { serializeValue } from "@harness/variants";
import { shallowReactive } from "vue";
import "virtual:uno.css";
import "../src/style.css";

type Scenario = "error" | "nested-error" | "truncated" | "edit-error" | "normal";
let scenario: Scenario = "normal";
let failRead = true;
let failWrite = true;
let heldRead: ReturnType<typeof Promise.withResolvers<void>> | undefined;
const entries = new Map<string, "file" | "directory">();
const reads: string[] = [];

const p = (path: string) =>
  OsFsPath.create({ harnessId: "local" as HarnessId, path });
const projectRoot = p("/project");
const toRelative = (fullPath: string): string => {
  if (fullPath === "/project") return "";
  return fullPath.startsWith("/project/") ? fullPath.slice("/project/".length) : fullPath.replace(/^\/+/, "");
};

class ExplorerTransport extends WebTransportClient {
  override async call(path: string, options: TransportCallOptions = {}): Promise<TransportPayload | void> {
    const input = typeof options.body === "string" ? JSON.parse(options.body) : {};
    if (path === "rpc:workspaceBrowse.readDir") {
      const dirPath = typeof input.dir === "string" ? input.dir : (input.dir?.path ?? "/project");
      const relativePath = toRelative(dirPath);
      reads.push(relativePath);
      if (heldRead) await heldRead.promise;
      if (failRead && ((scenario === "error" && !relativePath) || (scenario === "nested-error" && relativePath === "restricted"))) {
        return JSON.stringify(
          serializeValue({
            ok: false,
            reason: FsPermissionError.create({ path: p(dirPath) }),
            message: "Permission denied: this folder cannot be read.",
          }),
        );
      }
      return JSON.stringify(
        serializeValue({
          ok: true,
          value: {
            entries: [...entries]
              .filter(([entry]) => entry.split("/").slice(0, -1).join("/") === relativePath)
              .map(([rel, type]) => ({
                name: rel.split("/").at(-1)!,
                path: p(`/project/${rel}`),
                relativePath: rel,
                type,
                size: 0,
                mtimeMs: 1,
              })),
            truncated: scenario === "truncated" && !relativePath,
          },
        }),
      );
    }
    if (path === "rpc:workspaceBrowse.setSessionRoots") return;
    return super.call(path, options);
  }

  override async *stream(path: string, options: TransportCallOptions = {}) {
    if (path !== "stream:fs.watch") yield* super.stream(path, options);
  }
}

class ExplorerCatalogs extends StateSyncClientService {
  private readonly workspaces = { items: shallowReactive<Workspace[]>([]) };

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
  FsService,
  createDescriptor(UiEditorService, { draftStore: { indexedDB: null } }),
  UiNotificationService,
]);
scope.setup(() => {
  scope.get(FsService).useProvider({
    type: OsFsPath,
    capabilities: () => ({ read: true, write: true, watch: false, listDir: true }),
    stat: async (path) => ({
      type: entries.get(toRelative(path.path)) ?? "file",
      size: 0,
      mtimeMs: 1,
    }),
    read: async () => ({ bytes: new Uint8Array(0), size: 0, mtimeMs: 1, tooLarge: false }),
    write: async (path, bytes) => {
      if (scenario === "edit-error" && failWrite) {
        throw new FsError(FsPermissionError.create({ path }), "The folder is read-only.");
      }
      const rel = toRelative(path.path);
      const parts = rel.split("/").filter(Boolean);
      parts.forEach((_, index) => {
        entries.set(parts.slice(0, index + 1).join("/"), index === parts.length - 1 ? "file" : "directory");
      });
      return { size: bytes.byteLength, mtimeMs: 1 };
    },
    mkdir: async (path) => {
      if (scenario === "edit-error" && failWrite) {
        throw new FsError(FsPermissionError.create({ path }), "The folder is read-only.");
      }
      const rel = toRelative(path.path);
      const parts = rel.split("/").filter(Boolean);
      parts.forEach((_, index) => {
        entries.set(parts.slice(0, index + 1).join("/"), "directory");
      });
    },
    rename: async (from, to) => {
      if (scenario === "edit-error" && failWrite) {
        throw new FsError(FsPermissionError.create({ path: from }), "The folder is read-only.");
      }
      const oldRel = toRelative(from.path);
      const newRel = toRelative(to.path);
      const type = entries.get(oldRel) ?? "file";
      entries.delete(oldRel);
      entries.set(newRel, type);
      return { path: to };
    },
    delete: async (path) => {
      if (scenario === "edit-error" && failWrite) {
        throw new FsError(FsPermissionError.create({ path }), "The folder is read-only.");
      }
      return entries.delete(toRelative(path.path));
    },
  });
});

export async function mountExplorer(mode: Scenario = "normal"): Promise<void> {
  scenario = mode;
  entries.set("alpha.txt", "file");
  entries.set("restricted", "directory");
  entries.set("sub", "directory");
  entries.set("sub/inside.txt", "file");
  await scope.ready();
  const workspace = scope.get(UiWorkspaceManagerService);
  await workspace.getRoot(projectRoot).loadDir().catch(() => {});
  workspace.createWorkspace({ name: "Explorer interaction review", folders: [projectRoot] });
  await mountExplorerPanel(scope);
}

export function recover(): void { failRead = false; failWrite = false; }
export function holdRead(): void { heldRead = Promise.withResolvers<void>(); }
export function releaseRead(): void { heldRead?.resolve(); heldRead = undefined; }
export function readRequests(): string[] { return [...reads]; }
export function editorState() {
  const tabs = [...scope.get(UiTabsService).tabs.values()];
  return {
    pinned: tabs.map((tab) => tab.pinned),
    preview: scope.get(UiEditorService).previewPath.value !== null,
  };
}

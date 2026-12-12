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
import { TransportClient, type TransportPayload, type TransportCallOptions } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { UiConfigService } from "@harness/ui-config";
import { provideScope } from "@harness/ui-di";
import { UiEditorService } from "@harness/ui-editor";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { SessionsStateSyncContract, UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import {
  UiWorkspaceService,
  WorkspaceStateSyncContract,
  type Workspace,
} from "@harness/ui-workspace";
import { createApp, h, shallowReactive } from "vue";
import "virtual:uno.css";
import "../src/style.css";

type Scenario = "error" | "nested-error" | "truncated" | "edit-error" | "normal";
let scenario: Scenario = "normal";
let failRead = true;
let failWrite = true;
let heldRead: ReturnType<typeof Promise.withResolvers<void>> | undefined;
const entries = new Map<string, "file" | "directory">();
const reads: string[] = [];

class ExplorerTransport extends WebTransportClient {
  override async call(path: string, options: TransportCallOptions = {}): Promise<TransportPayload | void> {
    const input = typeof options.body === "string" ? JSON.parse(options.body) : {};
    if (path === "rpc:workspace.browseRoot") return JSON.stringify({ root: "/project" });
    if (path === "rpc:workspace.readDir") {
      const relativePath = input.relativePath ?? "";
      reads.push(relativePath);
      if (heldRead) await heldRead.promise;
      if (failRead && ((scenario === "error" && !relativePath) || (scenario === "nested-error" && relativePath === "restricted"))) {
        throw new Error("Permission denied: this folder cannot be read.");
      }
      return JSON.stringify({ entries: [...entries].filter(([entry]) => entry.split("/").slice(0, -1).join("/") === relativePath).map(([relativePath, type]) => ({
        name: relativePath.split("/").at(-1), path: `/project/${relativePath}`, relativePath, type, size: 0, mtimeMs: 1,
      })), truncated: scenario === "truncated" && !relativePath });
    }
    if (path === "rpc:workspace.createDir" || path === "rpc:workspace.createFile") {
      if (scenario === "edit-error" && failWrite) throw new Error("The folder is read-only.");
      const parts = input.relativePath.split("/");
      parts.forEach((_: string, index: number) => entries.set(parts.slice(0, index + 1).join("/"), index === parts.length - 1 && path.endsWith("createFile") ? "file" : "directory"));
      return JSON.stringify({ path: `/project/${input.relativePath}`, mtimeMs: 1 });
    }
    if (path === "rpc:workspace.renamePath") {
      if (scenario === "edit-error" && failWrite) throw new Error("The folder is read-only.");
      const type = entries.get(input.oldRelativePath)!;
      entries.delete(input.oldRelativePath);
      entries.set(input.newRelativePath, type);
      return JSON.stringify({ path: `/project/${input.newRelativePath}` });
    }
    if (path === "rpc:workspace.readFile") return JSON.stringify({ path: `/project/${input.relativePath}`, content: "", encoding: "utf-8", mtimeMs: 1, size: 0, binary: false, tooLarge: false });
    return super.call(path, options);
  }

  override async *stream(path: string, options: TransportCallOptions = {}) {
    if (path !== "stream:workspace.watchRoots") yield* super.stream(path, options);
  }
}

class ExplorerCatalogs extends StateSyncClientService {
  private readonly workspaces = { items: shallowReactive<Workspace[]>([]) };

  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: { items: [] } } as unknown as StateSyncClient<T>;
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

export async function mountExplorer(mode: Scenario = "normal"): Promise<void> {
  scenario = mode;
  entries.set("alpha.txt", "file");
  entries.set("restricted", "directory");
  const workspace = scope.get(UiWorkspaceService);
  await scope.ready();
  await workspace.getRoot("/project").loadDir().catch(() => {});
  workspace.createWorkspace({ name: "Explorer interaction review", folders: ["/project"] });
  createApp({ setup() { provideScope(scope); return () => h(FilesPanel); } }).mount("#app");
}

export function recover(): void { failRead = false; failWrite = false; }
export function holdRead(): void { heldRead = Promise.withResolvers<void>(); }
export function releaseRead(): void { heldRead?.resolve(); heldRead = undefined; }
export function readRequests(): string[] { return [...reads]; }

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
import { UiConfigService } from "@harness/config/ui";
import { provideScope } from "@harness/ui-di";
import { UiEditorService } from "@harness/ui-editor";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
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
import { createApp, Fragment, h, shallowReactive } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const p = (path: string) =>
  OsFsPath.create({ harnessId: "local" as HarnessId, path });

class ExplorerTransport extends TransportClient {
  override async call(route: string, options?: TransportCallOptions) {
    if (route === "rpc:workspaceBrowse.readDir") {
      return JSON.stringify({ ok: true, value: { entries: [], truncated: false } });
    }
    if (route === "rpc:workspaceBrowse.setSessionRoots") return;
    if (route === "rpc:file-picker.list") {
      const { path = "/" } = JSON.parse(options?.body as string);
      const name = path === "/" ? "workspace" : path === "/workspace" ? "nested" : undefined;
      const parentPath = path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/";
      return JSON.stringify(
        serializeValue({
          path: p(path),
          parent: parentPath ? p(parentPath) : null,
          home: p("/"),
          separator: "/",
          truncated: false,
          entries: name ? [{ name, path: p(`${path === "/" ? "" : path}/${name}`), type: "directory" }] : [],
        }),
      );
    }
    throw new Error(`Unexpected RPC: ${route}`);
  }

  override async *stream(_path: string, _body?: TransportPayload, signal?: AbortSignal) {
    if (signal && !signal.aborted) {
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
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
    if (contract.namespace === "session-digest") {
      return { digests: {} } as unknown as StateSyncClient<T>;
    }
    throw new Error(`Unexpected catalog: ${contract.namespace}`);
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, ExplorerTransport],
  RpcClientService,
  StreamClientService,
  [StateSyncClientService, ExplorerCatalogs],
  UiStorageService,
  UiSessionManagerService,
  UiSessionDigestService,
  UiWorkspaceManagerService,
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

function mountFilesPicker(): void {
  createApp({
    setup() {
      provideScope(scope);
      return () => h(Fragment, [h(FilesPanel), h(FilePickerHost)]);
    },
  }).mount("#app");
}

let previous: UiFilePickerService;
let oldResolve: NonNullable<UiFilePickerService["activeSession"]["value"]>["resolve"];
const controller = new AbortController();
let settled = false;
export async function startOwnedPicker(): Promise<void> {
  await scope.ready();
  mountFilesPicker();
  previous = scope.get(UiFilePickerService);
  const obsolete = previous.pickOpen({ initialPath: "/", title: "Old picker" }, controller.signal);
  void obsolete.then(() => { settled = true; });
  oldResolve = previous.activeSession.value!.resolve;
}
export async function replacePicker(): Promise<boolean> {
  const { replaceService } = await import("@harness/di");
  replaceService(UiFilePickerService, class extends UiFilePickerService {});
  await scope.ready();
  return settled;
}
export async function staleRequest(): Promise<boolean> {
  return await previous.pickOpen() === undefined && previous.activeSession.value === null;
}
export function openReplacement(): void {
  void scope.get(UiFilePickerService).pickOpen({ initialPath: "/", title: "Replacement" });
}
export function settleObsolete(): void {
  oldResolve([p("/obsolete")]);
  controller.abort();
}
export function hasReplacement(): boolean {
  return scope.get(UiFilePickerService).activeSession.value?.title === "Replacement";
}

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
import { TransportClient, type TransportCallOptions, type TransportPayload } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { UiConfigService } from "@harness/config/ui";
import { provideScope } from "@harness/ui-di";
import { UiEditorService } from "@harness/ui-editor";
import { UiFileDecorationsService } from "@harness/ui-file-decorations";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { SessionsStateSyncContract, UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import { TabHeader, UiTabsService, type TabInstance } from "@harness/ui-tabs";
import { workbenchServices } from "./workbench.fixture.ts";
import {
  UiWorkspaceManagerService,
  WorkspaceStateSyncContract,
  type Workspace,
} from "@harness/ui-workspace";
import { createApp, h, shallowReactive, shallowRef } from "vue";
import { bindFileEditorTab, FileEditorTabDescriptor } from "../../../packages/ui-editor/src/tabs/FileEditorTab.ts";
import { VscodeConfigService } from "@harness/vscode-config";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import { createMainThreadFileDecorations } from "../../../packages/vscode-ext-host/src/main-thread/file-decorations.ts";
import { useExtHostFileDecorations } from "@harness/vscode-ext-host/workbench";
import { VirtualTextEditorTabs } from "../../../packages/vscode-window-compat/src/virtual-text-editor-tabs.ts";
import { Uri } from "../../../packages/vscode-types/src/index.ts";
import { serializeValue } from "@harness/variants";
import "virtual:uno.css";
import "../src/style.css";

const p = (path: string) =>
  OsFsPath.create({ harnessId: "local" as HarnessId, path });

class ExplorerTransport extends WebTransportClient {
  override async call(path: string, _options: TransportCallOptions = {}): Promise<TransportPayload | void> {
    if (path === "rpc:workspaceBrowse.readDir") {
      return JSON.stringify(
        serializeValue({
          ok: true,
          value: {
            entries: [
              { name: "sample.txt", path: p(`${ownerRoot}/sample.txt`), relativePath: "sample.txt", type: "file", size: 7, mtimeMs: 1 },
              { name: "nested", path: p(`${ownerRoot}/nested`), relativePath: "nested", type: "directory", size: 0, mtimeMs: 1 },
            ],
            truncated: false,
          },
        }),
      );
    }
    if (path === "rpc:workspaceBrowse.setSessionRoots") return;
    throw new Error(`Unexpected fixture RPC: ${path}`);
  }
  override async *stream(_path: string, _options: TransportCallOptions = {}) {}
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
    if (contract.namespace === "session-digest") return { digests: { items: new Map() } } as unknown as StateSyncClient<T>;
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
  UiExplorerService,
  UiFileDecorationsService,
  UiFileIconsService,
  UiFilePickerService,
  UiTabsService,
  ...workbenchServices,
  UiConfigService,
  FsService,
  UiEditorService,
  UiNotificationService,
  VscodeConfigService,
]);
scope.setup(() => {
  const encoder = new TextEncoder();
  scope.get(FsService).useProvider({
    type: OsFsPath,
    capabilities: () => ({ read: true, write: true, watch: false, listDir: true }),
    stat: async () => ({ type: "file", size: 7, mtimeMs: 1 }),
    read: async () => ({ bytes: encoder.encode("sample\n"), size: 7, mtimeMs: 1, tooLarge: false }),
  });
});


const invoke = (command: string, args: unknown[]) => (window as unknown as { invokeDecoration(command: string, args: unknown[]): Promise<unknown> }).invokeDecoration(command, args);
const decorations = createMainThreadFileDecorations((_session, command, args) => invoke(command, args));
const foreground = shallowRef(true);
const active = shallowRef<{ key: string; client: unknown }>();
const host = Object.assign(Object.create(WorkspaceExtensionHostClient.prototype), {
  foregroundState: foreground,
  fileDecorations: decorations,
  ownsUri: (uri: { fsPath: string; path: string; scheme: string }) =>
    (uri.scheme === "file" ? uri.fsPath : uri.path).startsWith(`${ownerRoot}/`),
  id: "decorations",
});
let ownerRoot = "";
const client = Object.assign(Object.create(ExtensionHostClientService.prototype), {
  active,
  workspaceHostId: () => ownerRoot,
});
class FixtureClient extends ExtensionHostClientService { constructor() { return client; } }
scope.provide(ExtensionHostClientService, FixtureClient);
let fileTab: TabInstance;
let virtualTab: TabInstance;
function header(tab: TabInstance) {
  return h(TabHeader, { params: {
    api: { id: tab.tabId, title: tab.title, isVisible: true,
      onDidVisibilityChange: () => ({ dispose() {} }),
      onDidTitleChange: () => ({ dispose() {} }),
    },
  } as never });
}
export async function mount(root: string) {
  ownerRoot = root;
  const rootOsPath = p(root);
  active.value = { key: root, client: host };
  await scope.ready();
  scope.setup(() => useExtHostFileDecorations());
  const workspace = scope.get(UiWorkspaceManagerService);
  await workspace.getRoot(rootOsPath).loadDir();
  workspace.createWorkspace({ folders: [rootOsPath] });
  const tabs = scope.get(UiTabsService);
  const editor = scope.get(UiEditorService);
  const doc = await editor.openDocument(rootOsPath.join("sample.txt"));
  fileTab = tabs.open(
    FileEditorTabDescriptor.create({ documentId: doc.id, path: doc.path, name: doc.name }),
  );
  bindFileEditorTab(tabs, editor, fileTab, doc);
  const virtual = scope.run(() => new VirtualTextEditorTabs(tabs, () => { throw new Error("Editor content is outside this header fixture"); }));
  const uri = Uri.parse("deco:/virtual.txt?revision=7#selection");
  void virtual.show("decorations", "virtual", { uri: uri.toJSON(), text: "virtual", languageId: "plaintext", version: 1, isDirty: false, isClosed: false, eol: 1 }, () => {}).catch(() => {});
  virtualTab = [...tabs.tabs.values()].find(tab => tab.resource?.owner === "decorations")!;
  createApp({ setup() { provideScope(scope); return () => h("div", [
    h("div", { style: "height:350px" }, [h(FilesPanel)]),
    header(fileTab), header(virtualTab),
  ]); } }).mount("#app");
}
export function dispatch(session: string, method: string, args: unknown[]) {
  return decorations.handle(session, method, args, foreground.value);
}
export function dirty() {
  const editor = scope.get(UiEditorService);
  const doc = editor.getDocument(p(`${ownerRoot}/sample.txt`))!;
  doc.content += "changed";
}
export function configure(key: string, value: boolean) { scope.get(VscodeConfigService).set(key, value); }
export function switchWorkspace() {
  foreground.value = false;
  decorations.clear();
  ownerRoot = "/other-workspace";
}

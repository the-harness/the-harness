import { createApp, h } from "vue";
import { createDescriptor, Scope } from "@harness/di";
import { FsService, OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import { PanelHost, UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { DockviewVue, themeDark, type DockviewReadyEvent, type IDockviewPanelProps } from "dockview-vue";
import { UiConfigService } from "@harness/config/ui";
import { UiEditorService, FileEditorTabDescriptor, FileEditorView, openFileEditorTab, type EditorDocument } from "@harness/ui-editor";
import { wireDirectRpcFsFixture } from "./fs-fixture-helper.ts";
import "dockview-vue/dist/styles/dockview.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
  StateSyncClientService, StreamClientService, UiConfigService, UiNotificationService,
  UiSessionManagerService, UiSessionDigestService, UiStorageService, UiTabsService, UiThemeService,
  UiWorkspaceManagerService, createDescriptor(FsService, { allowFallbackForwarding: true }), UiEditorService,
]);
const fsReady = wireDirectRpcFsFixture(scope, scope.get(UiEditorService));
scope.setup(() => {
  scope.get(UiTabsService).useRenderer({ descriptor: FileEditorTabDescriptor, component: FileEditorView });
});
const mounted = Promise.withResolvers<void>();
createApp({
  setup() {
    provideScope(scope);
    return () => h("div", { style: { height: "100%" } }, [
      h(DockviewVue, {
        theme: themeDark,
        style: { height: "100%" },
        onReady: ({ api }: DockviewReadyEvent) => {
          scope.get(UiTabsService).attach(api);
          mounted.resolve();
        },
      }, { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) }),
      h(NotificationCenter),
    ]);
  },
}).mount("#app");

let opening: Promise<EditorDocument>;
let release: ReturnType<typeof Promise.withResolvers<void>>;
let readError: string | undefined;
let writeError: string | undefined;
let writes = 0;
let watcherReady = false;
let currentHarnessId = "local" as HarnessId;
const toOsPath = (path: string) => OsFsPath.create({ harnessId: currentHarnessId, path });

export async function openFile(root: string, relativePath: string, options: { hold?: boolean; readError?: string } = {}) {
  await scope.ready();
  const [harnessId] = await Promise.all([fsReady, mounted.promise]);
  currentHarnessId = harnessId;
  const rootPath = OsFsPath.create({ harnessId, path: root });
  const source = scope.get(UiWorkspaceManagerService).getRoot(rootPath);
  source.onFileChange(event => {
    if (event.relativePath === "watch-ready.txt") watcherReady = true;
  });
  const fs = scope.get(FsService);
  const read = fs.read.bind(fs);
  const write = fs.write.bind(fs);
  release = Promise.withResolvers<void>();
  if (!options.hold) release.resolve();
  readError = options.readError;
  fs.read = async (...args) => {
    await release.promise;
    if (readError) throw new Error(readError);
    return read(...args);
  };
  fs.write = async (...args) => {
    writes++;
    if (writeError) throw new Error(writeError);
    return write(...args);
  };
  const filePath = rootPath.join(relativePath);
  opening = scope.get(UiEditorService).openDocument(filePath);
  await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), { path: filePath, preview: false });
}

export function releaseRead() { release.resolve(); }
export function failRead(error?: string) { readError = error; }
export function failWrite(error?: string) { writeError = error; }
export function writeCount() { return writes; }
export function watchReady() { return watcherReady; }
export async function loadedVersion() { return (await opening).mtimeMs; }
export function editFile(path: string, content: string) { scope.get(UiEditorService).updateContent(toOsPath(path), content); }
export function workingCopy(path: string) {
  const doc = scope.get(UiEditorService).getDocument(toOsPath(path))!;
  return { content: doc.content, savedContent: doc.savedContent, externalChanged: doc.externalChanged };
}
export async function reloadFile(path: string) {
  await scope.get(UiEditorService).reloadDocument(toOsPath(path));
  return scope.get(UiEditorService).getDocument(toOsPath(path))?.error;
}
export async function saveFile(path: string) {
  try {
    await scope.get(UiEditorService).saveDocument(toOsPath(path));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

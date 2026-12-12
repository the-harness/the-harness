import { createApp, h } from "vue";
import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { PanelHost, UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { DockviewVue, themeDark, type DockviewReadyEvent, type IDockviewPanelProps } from "dockview-vue";
import { UiConfigService } from "@harness/ui-config";
import { UiEditorService, FileEditorTabDescriptor, FileEditorView, openFileEditorTab, type EditorDocument } from "@harness/ui-editor";
import "dockview-vue/dist/styles/dockview.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
  StateSyncClientService, StreamClientService, UiConfigService, UiNotificationService,
  UiSessionsService, UiStorageService, UiTabsService, UiWorkbenchService,
  UiWorkspaceService, UiEditorService,
]);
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
          scope.get(UiWorkbenchService).attach(api);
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

export async function openFile(root: string, relativePath: string, options: { hold?: boolean; readError?: string } = {}) {
  await scope.ready();
  await mounted.promise;
  const source = scope.get(UiWorkspaceService).getRoot(root);
  source.onFileChange(event => {
    if (event.relativePath === "watch-ready.txt") watcherReady = true;
  });
  const read = source.readFile.bind(source);
  const write = source.writeFile.bind(source);
  release = Promise.withResolvers<void>();
  if (!options.hold) release.resolve();
  readError = options.readError;
  source.readFile = async relativePath => {
    await release.promise;
    if (readError) throw new Error(readError);
    return read(relativePath);
  };
  source.writeFile = async (...args) => {
    writes++;
    if (writeError) throw new Error(writeError);
    return write(...args);
  };
  opening = scope.get(UiEditorService).openDocument(root, relativePath);
  await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), { root, relativePath, preview: false });
}

export function releaseRead() { release.resolve(); }
export function failRead(error?: string) { readError = error; }
export function failWrite(error?: string) { writeError = error; }
export function writeCount() { return writes; }
export function watchReady() { return watcherReady; }
export async function loadedVersion() { return (await opening).mtimeMs; }
export function editFile(path: string, content: string) { scope.get(UiEditorService).updateContent(path, content); }
export function workingCopy(path: string) {
  const doc = scope.get(UiEditorService).getDocument(path)!;
  return { content: doc.content, savedContent: doc.savedContent, externalChanged: doc.externalChanged };
}
export async function reloadFile(path: string) {
  await scope.get(UiEditorService).reloadDocument(path);
  return scope.get(UiEditorService).getDocument(path)?.error;
}
export async function saveFile(path: string) {
  try {
    await scope.get(UiEditorService).saveDocument(path);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

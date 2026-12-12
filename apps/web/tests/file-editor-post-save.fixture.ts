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
import { UiEditorService, FileEditorTabDescriptor, FileEditorView, openFileEditorTab } from "@harness/ui-editor";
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

let watcherReady = false;
let events = 0;
let lastSave = 0;
let lastEventDelay = 0;
let reads = 0;
let releaseWrite: ReturnType<typeof Promise.withResolvers<void>> | undefined;
let save: Promise<void> | undefined;

export async function openFile(root: string, relativePath: string) {
  await scope.ready();
  await mounted.promise;
  const source = scope.get(UiWorkspaceService).getRoot(root);
  source.onFileChange(event => {
    if (event.relativePath === "watch-ready.txt") watcherReady = true;
    if (event.relativePath === relativePath && event.type === "change") {
      events++;
      lastEventDelay = Date.now() - lastSave;
    }
  });
  const read = source.readFile.bind(source);
  const write = source.writeFile.bind(source);
  source.readFile = (...args) => { reads++; return read(...args); };
  source.writeFile = async (...args) => {
    const result = await write(...args);
    await releaseWrite?.promise;
    lastSave = Date.now();
    return result;
  };
  await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), { root, relativePath, preview: false });
}

export function watchReady() { return watcherReady; }
export function observations() { return { events, lastEventDelay, reads }; }
export function workingCopy(path: string) {
  const doc = scope.get(UiEditorService).getDocument(path)!;
  return { content: doc.content, savedContent: doc.savedContent, externalChanged: doc.externalChanged };
}
export function editFile(path: string, content: string) { scope.get(UiEditorService).updateContent(path, content); }
export async function saveFile(path: string) { await scope.get(UiEditorService).saveDocument(path); }
export function startHeldSave(path: string) {
  releaseWrite = Promise.withResolvers<void>();
  save = scope.get(UiEditorService).saveDocument(path);
}
export async function finishSave() { releaseWrite?.resolve(); await save; }
export function retireEditor() { scope.unprovide(UiEditorService); }

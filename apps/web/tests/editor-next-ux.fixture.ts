import * as monaco from "monaco-editor";
import { createApp, effectScope, h } from "vue";
import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { PanelHost, UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { DockviewVue, themeDark, type DockviewReadyEvent, type IDockviewPanelProps } from "dockview-vue";
import { Config, UiConfigService } from "@harness/ui-config";
import { EditorOptionsField, UiEditorService, FileEditorTabDescriptor, DiffEditorTabDescriptor, FileEditorView, DiffEditorView, openFileEditorTab, openDiffEditorTab } from "@harness/ui-editor";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import "dockview-vue/dist/styles/dockview.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
  StateSyncClientService, StreamClientService, UiConfigService, UiNotificationService,
  UiSessionsService, UiStorageService, UiTabsService, UiWorkbenchService,
  UiWorkspaceService, UiEditorService, UiBreakpointsService,
]);
const appScope = () => scope;
scope.setup(() => {
  const tabs = scope.get(UiTabsService);
  tabs.useRenderer({ descriptor: FileEditorTabDescriptor, component: FileEditorView });
  tabs.useRenderer({ descriptor: DiffEditorTabDescriptor, component: DiffEditorView });
});
const mounted = Promise.withResolvers<void>();
createApp({
  setup() {
    provideScope(scope);
    return () => h(DockviewVue, {
      theme: themeDark, style: { height: "100%" },
      onReady: ({ api }: DockviewReadyEvent) => {
        scope.get(UiWorkbenchService).attach(api);
        mounted.resolve();
      },
    }, { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) });
  },
}).mount("#app");

const disk = new Map<string, string>();
export async function open(root: string, kind = "file", unavailable?: string) {
  await scope.ready();
  await mounted.promise;
  disk.set("before.txt", "First line\nPrevious line\nThird line\n");
  disk.set("after.txt", "First line\nSecond line\nThird line\n");
  const source = scope.get(UiWorkspaceService).getRoot(root);
  source.readFile = async (relativePath) => ({
    path: `${root}/${relativePath}`, content: disk.get(relativePath)!, encoding: "utf-8",
    mtimeMs: 1, size: unavailable === "large" ? 6 * 1024 * 1024 : disk.get(relativePath)!.length,
    binary: unavailable === "binary", tooLarge: unavailable === "large",
  });
  source.writeFile = async (relativePath, content) => {
    disk.set(relativePath, content);
    return { mtimeMs: 2, size: content.length };
  };
  if (kind === "diff") await openDiffEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    original: { root, relativePath: "before.txt" }, modified: { root, relativePath: "after.txt" }, preview: false,
  });
  else await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), { root, relativePath: "after.txt", preview: false });
}

export function correct(root: string) {
  const source = scope.get(UiWorkspaceService).getRoot(root);
  disk.set("after.txt", "Recovered text content\n");
  source.readFile = async (relativePath) => ({
    path: `${root}/${relativePath}`, content: disk.get(relativePath)!, encoding: "utf-8",
    mtimeMs: 2, size: disk.get(relativePath)!.length, binary: false, tooLarge: false,
  });
}

export function deleteOriginal(root: string) {
  scope.get(UiEditorService).getDocument(`${root}/before.txt`)!.externalDeleted = true;
}

export function saved() { return disk.get("after.txt"); }
export async function ready() {
  await monaco.editor.getDiffEditors()[0]?.waitForDiff();
}

export function documentState(root: string, side = "after") {
  const document = appScope().get(UiEditorService).getDocument(`${root}/${side}.txt`)!;
  return { loading: document.loading, deleted: document.externalDeleted, content: document.content };
}

export function breakpoint(root: string, detailed = false) {
  const service = appScope().get(UiBreakpointsService);
  service.setSupportedLanguages(["plaintext"]);
  service.upsert([{
    id: "next-ux", path: `${root}/after.txt`, line: 2, column: 1, enabled: true,
    ...(detailed ? { condition: "count > 3", hitCondition: "4", logMessage: "count={count}" } : {}),
  }]);
}

export function unsupportedLanguage(root: string) {
  const service = appScope().get(UiEditorService);
  service.setDocumentLanguage(service.getDocument(`${root}/after.txt`)!, "json");
}

export function breakpointCount() {
  return appScope().get(UiBreakpointsService).breakpoints.value.length;
}

export function blockCursor() {
  const layer = new Config();
  layer.set(EditorOptionsField, { cursorStyle: "block", cursorBlinking: "solid" });
  effectScope().run(() => appScope().get(UiConfigService).useLayer(layer));
  const editor = monaco.editor.getEditors().find((value) => value.getModel()?.getValue().includes("Second line"))!;
  editor.setPosition({ lineNumber: 2, column: 2 });
  editor.focus();
}

export function cursorStyle() {
  const editor = monaco.editor.getEditors().find((value) => value.getModel()?.getValue().includes("Second line"))!;
  return editor.getOption(monaco.editor.EditorOption.cursorStyle);
}

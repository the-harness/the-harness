import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { VscodeTextDocument, VscodeWorkspaceCompatService, Uri, Selection, Position } from "@harness/vscode-workspace-compat";
import { createApp, h } from "vue";
import { Scope } from "@harness/di";
import { FsService, OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import { PanelHost, UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { DockviewVue, themeDark, type DockviewReadyEvent, type IDockviewPanelProps } from "dockview-vue";
import { UiConfigService } from "@harness/config/ui";
import { UiEditorService, FileEditorTabDescriptor, DiffEditorTabDescriptor, FileEditorView, DiffEditorView } from "@harness/ui-editor";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import "dockview-vue/dist/styles/dockview.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
  StateSyncClientService, StreamClientService, UiConfigService, UiNotificationService,
  UiSessionManagerService, UiSessionDigestService, UiStorageService, UiTabsService, UiThemeService,
  UiWorkspaceManagerService, FsService, UiEditorService, UiBreakpointsService, VscodeWorkspaceCompatService, VscodeWindowCompatService,
]);
const encoder = new TextEncoder();
scope.setup(() => {
  scope.get(FsService).useProvider({
    type: OsFsPath,
    capabilities: () => ({ read: true, write: true, watch: false, listDir: true }),
    stat: async () => ({ type: "file", size: 20, mtimeMs: 1, writable: true }),
    read: async () => {
      const bytes = encoder.encode("first\nsecond\nthird\n");
      return { bytes, size: bytes.byteLength, mtimeMs: 1, tooLarge: false };
    },
  });
  scope.get(VscodeWindowCompatService);
  const tabs = scope.get(UiTabsService);
  tabs.useRenderer({ descriptor: FileEditorTabDescriptor, component: FileEditorView });
  tabs.useRenderer({ descriptor: DiffEditorTabDescriptor, component: DiffEditorView });
});
await scope.ready();
const mounted = Promise.withResolvers<void>();
createApp({
  setup() {
    provideScope(scope);
    return () => h(DockviewVue, {
      theme: themeDark, style: { height: "100%" },
      onReady: ({ api }: DockviewReadyEvent) => {
        scope.get(UiTabsService).attach(api);
        mounted.resolve();
      },
    }, { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) });
  },
}).mount("#app");

const editors: import("@harness/vscode-window-compat").VscodeTextEditor[] = [];
const events: { index: number; column: number | undefined }[] = [];
scope.get(VscodeWindowCompatService).onDidChangeTextEditorViewColumn(event => events.push({ index: editors.indexOf(event.textEditor), column: event.viewColumn }));
export async function open(file: string, column: number, preserveFocus: boolean, virtual: boolean) {
  await scope.ready();
  await mounted.promise;
  const window = scope.get(VscodeWindowCompatService);
  const fileOsPath = OsFsPath.create({ harnessId: "local" as HarnessId, path: file });
  const editor = virtual
    ? await window.showVirtualTextDocument("test", "same", { uri: Uri.parse("columns:/same.txt").toJSON(), text: "virtual\nsecond\n", languageId: "plaintext", version: 1, isDirty: false, isClosed: false, eol: 1 }, column, preserveFocus, () => {})
    : await window.showTextDocument(new VscodeTextDocument(await scope.get(UiEditorService).openDocument(fileOsPath), scope.get(UiEditorService)), column, preserveFocus);
  let index = editors.indexOf(editor);
  if (index === -1) { index = editors.length; editors.push(editor); }
  return { index, column: editor.viewColumn, active: editors.indexOf(window.activeTextEditor.value!) };
}
export function state() { return { columns: editors.map(editor => editor.viewColumn), events, active: editors.indexOf(scope.get(VscodeWindowCompatService).activeTextEditor.value!) }; }
export async function select(index: number, line: number) {
  editors[index]!.selection = new Selection(new Position(line, 0), new Position(line, 0));
  return editors.map(editor => editor.selection.active.line);
}
export function move(index: number, column: number) {
  const tabs = scope.get(UiTabsService);
  const tab = [...tabs.tabs.values()].find(tab => scope.get(UiEditorService).getEditorView(tab.tabId)?.getId() === editors[index]!.id)!;
  tabs.move(tab.tabId, scope.get(VscodeWindowCompatService).tabGroupsSnapshot.value.groups[column - 1]!.id);
}

export function insert() {
  const group = scope.get(VscodeWindowCompatService).tabGroupsSnapshot.value.groups[0]!;
  scope.get(UiTabsService).splitGroup(group.id, "right");
}

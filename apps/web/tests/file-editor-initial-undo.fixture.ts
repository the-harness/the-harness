import { Scope } from "@harness/di";
import {
  UiEditorService,
  FileEditorTabDescriptor,
  FileEditorView,
  openFileEditorTab,
} from "@harness/ui-editor";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { UiConfigService } from "@harness/ui-config";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { PanelHost, UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import {
  DockviewVue,
  themeDark,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
} from "dockview-vue";
import * as monaco from "monaco-editor";
import { createApp, h } from "vue";
import "dockview-vue/dist/styles/dockview.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  RpcClientService,
  StateSyncClientService,
  StreamClientService,
  UiConfigService,
  UiNotificationService,
  UiSessionsService,
  UiStorageService,
  UiTabsService,
  UiWorkbenchService,
  UiWorkspaceService,
  UiEditorService,
]);
const tabs = scope.get(UiTabsService);
const editor = scope.get(UiEditorService);
const modelEdits: {
  previous: string;
  changes: readonly monaco.editor.IModelContentChange[];
}[] = [];
scope.onDispose(
  editor.onDidEditContent((_, previous, { changes }) => modelEdits.push({ previous, changes })),
);
scope.run(() =>
  tabs.useRenderer({ descriptor: FileEditorTabDescriptor, component: FileEditorView }),
);

const { promise: ready, resolve: markReady } = Promise.withResolvers<DockviewApi>();
createApp({
  setup() {
    provideScope(scope);
    return () =>
      h(
        DockviewVue,
        {
          theme: themeDark,
          style: { height: "100%" },
          onReady: ({ api }: DockviewReadyEvent) => {
            scope.get(UiWorkbenchService).attach(api);
            markReady(api);
          },
        },
        { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) },
      );
  },
}).mount("#app");

export async function openFile(root: string): Promise<void> {
  await ready;
  await openFileEditorTab(tabs, editor, { root, relativePath: "sample.txt" });
}

export function reloadFile(root: string): Promise<void> {
  return editor.reloadDocument(`${root}/sample.txt`);
}

async function splitFile(): Promise<void> {
  const dock = await ready;
  tabs.splitGroup(dock.activeGroup!.id, "right", { copyActiveTab: true });
}

async function closePane(index: number): Promise<void> {
  const dock = await ready;
  tabs.close(dock.panels[index]!.id);
}

function selectTextInEachPane(): void {
  const [left, right] = monaco.editor.getEditors();
  left!.setSelection(new monaco.Range(1, 1, 1, 2));
  right!.setSelection(new monaco.Range(1, 2, 1, 3));
}

function pushUndoStop(): void {
  monaco.editor.getEditors().find((view) => view.hasTextFocus())!.pushUndoStop();
}

function renameFile(root: string): Promise<void> {
  return editor.renameDocument(root, "sample.txt", "sample.ts");
}

function editorState() {
  return {
    models: monaco.editor.getModels().map((model) => ({
      uri: model.uri.toString(),
      language: model.getLanguageId(),
    })),
    selections: monaco.editor.getEditors().map((view) =>
      view.getModel()?.getValueInRange(view.getSelection()!),
    ),
    documents: [...editor.documents.values()].map((doc) => ({
      id: doc.id,
      name: doc.name,
      text: doc.content,
    })),
  };
}

const fileEditorFixture = {
  openFile,
  splitFile,
  closePane,
  selectTextInEachPane,
  pushUndoStop,
  renameFile,
  editorState,
  takeModelEdits: () => modelEdits.splice(0),
  disposeWorkbench: () => scope.dispose(),
};

declare global {
  interface Window {
    fileEditorFixture: typeof fileEditorFixture;
  }
}

window.fileEditorFixture = fileEditorFixture;

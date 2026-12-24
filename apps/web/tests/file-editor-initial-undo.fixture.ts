import { createDescriptor, Scope } from "@harness/di";
import { FsService, OsFsPath } from "@harness/fs";
import {
  UiEditorService,
  FileEditorTabDescriptor,
  FileEditorView,
  openFileEditorTab,
} from "@harness/ui-editor";
import { wireDirectRpcFsFixture } from "./fs-fixture-helper.ts";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { UiConfigService } from "@harness/config/ui";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import { PanelHost, UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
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
  UiSessionManagerService,
  UiSessionDigestService,
  UiStorageService,
  UiTabsService,
  UiThemeService,
  UiWorkspaceManagerService,
  createDescriptor(FsService, { allowFallbackForwarding: true }),
  UiEditorService,
]);
const tabs = scope.get(UiTabsService);
const editor = scope.get(UiEditorService);
const fsReady = wireDirectRpcFsFixture(scope, editor);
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
            tabs.attach(api);
            markReady(api);
          },
        },
        { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) },
      );
  },
}).mount("#app");

export async function openFile(root: string): Promise<void> {
  const [, harnessId] = await Promise.all([ready, fsReady]);
  const rootPath = OsFsPath.create({ harnessId, path: root });
  await openFileEditorTab(tabs, editor, { path: rootPath.join("sample.txt") });
}

export async function reloadFile(root: string): Promise<void> {
  const harnessId = await fsReady;
  return editor.reloadDocument(OsFsPath.create({ harnessId, path: root }).join("sample.txt"));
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

async function renameFile(root: string): Promise<void> {
  const harnessId = await fsReady;
  const rootPath = OsFsPath.create({ harnessId, path: root });
  return editor.renamePath(rootPath.join("sample.txt"), rootPath.join("sample.ts"));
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

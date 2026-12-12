import { createApp, h } from "vue";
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
import {
  UiWorkspaceService,
  type FileChangeListener,
  type ReadFileResult,
  type WorkspaceWatchEvent,
} from "@harness/ui-workspace";
import { DockviewVue, themeDark, type DockviewReadyEvent, type IDockviewPanelProps } from "dockview-vue";
import { UiConfigService } from "@harness/ui-config";
import {
  UiEditorService,
  FileEditorTabDescriptor,
  FileEditorView,
  openFileEditorTab,
} from "@harness/ui-editor";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import "dockview-vue/dist/styles/dockview.css";
import "../src/style.css";

const root = "/fixture";
const relativePath = "notes.txt";
const path = `${root}/${relativePath}`;

class EditorWorkspace extends UiWorkspaceService {
  private readonly listeners = new Set<FileChangeListener>();

  override onFileChange(listener: FileChangeListener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(type: WorkspaceWatchEvent["type"] = "change") {
    for (const listener of this.listeners) {
      const event = { type, root, relativePath, path };
      listener(event, root);
    }
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
  StateSyncClientService, StreamClientService, UiConfigService, UiNotificationService,
  UiSessionsService, UiStorageService, UiTabsService, UiWorkbenchService,
  [UiWorkspaceService, EditorWorkspace], UiEditorService, UiBreakpointsService,
]);
scope.setup(() => {
  scope.get(UiTabsService).useRenderer({ descriptor: FileEditorTabDescriptor, component: FileEditorView });
});
const mounted = Promise.withResolvers<void>();
createApp({
  setup() {
    provideScope(scope);
    return () => h(DockviewVue, {
      theme: themeDark,
      style: { height: "100%" },
      onReady: ({ api }: DockviewReadyEvent) => {
        scope.get(UiWorkbenchService).attach(api);
        mounted.resolve();
      },
    }, { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) });
  },
}).mount("#app");

const reads: Array<() => Promise<ReadFileResult>> = [];
function deferRead() {
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<ReadFileResult>();
  reads.push(() => {
    started.resolve();
    return response.promise;
  });
  return {
    started: started.promise,
    reply(content: string, mtimeMs: number) {
      response.resolve({ path, content, mtimeMs, size: content.length, encoding: "utf-8", binary: false, tooLarge: false });
    },
    fail() { response.reject(new Error("Stale read failure")); },
  };
}

export async function open() {
  await scope.ready();
  await mounted.promise;
  scope.get(UiWorkspaceService).getRoot(root).readFile = () => {
    const next = reads.shift();
    if (!next) throw new Error("Unexpected read");
    return next();
  };
  deferRead().reply("original", 1);
  await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    root, relativePath, preview: false,
  });
}

async function startWatchRead() {
  const read = deferRead();
  (scope.get(UiWorkspaceService) as EditorWorkspace).emit();
  await read.started;
  return read;
}

function snapshot() {
  const doc = scope.get(UiEditorService).getDocument(path)!;
  const { content, savedContent, mtimeMs, loading, externalChanged } = doc;
  return { content, savedContent, mtimeMs, loading, externalChanged };
}

function drain() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export async function editDuringAutomaticReload() {
  const read = await startWatchRead();
  scope.get(UiEditorService).updateContent(path, "local draft");
  read.reply("disk content", 2);
  await drain();
  return snapshot();
}

export async function manualReload() {
  deferRead().reply("disk content", 2);
  await scope.get(UiEditorService).reloadDocument(path);
  return snapshot();
}

export async function overlapAutomaticReloads(fail = false) {
  const older = await startWatchRead();
  const newer = await startWatchRead();
  newer.reply("newer disk content", 3);
  await drain();
  if (fail) older.fail();
  else older.reply("older disk content", 2);
  await drain();
  const doc = scope.get(UiEditorService).getDocument(path)!;
  return { ...snapshot(), error: doc.error };
}

export async function replaceOpenFile() {
  deferRead().reply("replacement", 2);
  (scope.get(UiWorkspaceService) as EditorWorkspace).emit("add");
  await drain();
  const doc = scope.get(UiEditorService).getDocument(path)!;
  return { ...snapshot(), externalDeleted: doc.externalDeleted };
}

export async function recreateDirtyFile() {
  const editor = scope.get(UiEditorService);
  const workspace = scope.get(UiWorkspaceService) as EditorWorkspace;
  editor.updateContent(path, "local draft");
  deferRead().reply("original", 1);
  workspace.emit("add");
  await drain();
  const afterUnchangedAdd = snapshot();
  workspace.emit("unlink");
  await drain();
  const doc = editor.getDocument(path)!;
  const wasDeleted = doc.externalDeleted;
  workspace.emit("add");
  await drain();
  return { afterUnchangedAdd, wasDeleted, afterRecreate: { ...snapshot(), externalDeleted: doc.externalDeleted } };
}

export async function deleteWhileReadingReplacement() {
  const read = deferRead();
  let readStarted = false;
  void read.started.then(() => { readStarted = true; });
  const workspace = scope.get(UiWorkspaceService) as EditorWorkspace;
  workspace.emit("add");
  await drain();
  const doc = scope.get(UiEditorService).getDocument(path)!;
  workspace.emit("unlink");
  await drain();
  read.reply("already gone", 2);
  await drain();
  return { ...snapshot(), externalDeleted: doc.externalDeleted, readStarted };
}

export async function reloadDuringReplacement(waitForReplacement = true) {
  const editor = scope.get(UiEditorService);
  editor.updateContent(path, "local draft");
  const explicit = deferRead();
  const reload = editor.reloadDocument(path);
  await explicit.started;
  const replacement = deferRead();
  (scope.get(UiWorkspaceService) as EditorWorkspace).emit("add");
  await drain();
  explicit.reply("original", 1);
  await drain();
  const doc = editor.getDocument(path)!;
  const afterReload = {
    content: doc.content, savedContent: doc.savedContent, mtimeMs: doc.mtimeMs, externalChanged: doc.externalChanged,
  };
  if (waitForReplacement) await replacement.started;
  replacement.reply("replacement", 2);
  await drain();
  await reload;
  return { afterReload, after: snapshot() };
}

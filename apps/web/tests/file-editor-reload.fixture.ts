import { createApp, h } from "vue";
import { Scope } from "@harness/di";
import { FsService, OsFsPath, type FsWatchEvent } from "@harness/fs";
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
import {
  UiWorkspaceManagerService,
  type FileChangeListener,
  type WorkspaceWatchEvent,
} from "@harness/ui-workspace";
import { DockviewVue, themeDark, type DockviewReadyEvent, type IDockviewPanelProps } from "dockview-vue";
import { UiConfigService } from "@harness/config/ui";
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
const rootOsPath = OsFsPath.create({ harnessId: "local" as HarnessId, path: root });
const fileOsPath = rootOsPath.join(relativePath);
const watchListeners = new Set<(event: FsWatchEvent) => void>();

interface MockReadResult {
  readonly content: string;
  readonly mtimeMs: number;
  readonly size: number;
}

class EditorWorkspace extends UiWorkspaceManagerService {
  private readonly listeners = new Set<FileChangeListener>();

  override onFileChange(listener: FileChangeListener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(type: WorkspaceWatchEvent["type"] = "change") {
    for (const listener of this.listeners) {
      const event: WorkspaceWatchEvent = { type, root: rootOsPath, relativePath, path: fileOsPath };
      listener(event, rootOsPath);
    }
    const fsEvent: FsWatchEvent =
      type === "overflow" || type === "reset"
        ? { type, path: rootOsPath }
        : { type, path: fileOsPath };
    for (const listener of watchListeners) listener(fsEvent);
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
  StateSyncClientService, StreamClientService, UiConfigService, UiNotificationService,
  UiSessionManagerService, UiSessionDigestService, UiStorageService, UiTabsService, UiThemeService,
  [UiWorkspaceManagerService, EditorWorkspace], FsService, UiEditorService, UiBreakpointsService,
]);
const reads: Array<() => Promise<MockReadResult>> = [];
scope.setup(() => {
  const encoder = new TextEncoder();
  scope.get(FsService).useProvider({
    type: OsFsPath,
    capabilities: () => ({ read: true, write: true, watch: true, listDir: true }),
    stat: async () => ({ type: "file", size: 0, mtimeMs: 1 }),
    read: async () => {
      const next = reads.shift();
      if (!next) throw new Error("Unexpected read");
      const res = await next();
      const bytes = encoder.encode(res.content);
      return { bytes, size: res.size, mtimeMs: res.mtimeMs, tooLarge: false };
    },
    async *watch(_targets, signal) {
      const queue: FsWatchEvent[] = [];
      let wake: (() => void) | undefined;
      const listener = (event: FsWatchEvent) => {
        queue.push(event);
        wake?.();
        wake = undefined;
      };
      watchListeners.add(listener);
      const onAbort = () => { wake?.(); wake = undefined; };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        while (!signal?.aborted) {
          const event = queue.shift();
          if (event) {
            yield event;
            continue;
          }
          await new Promise<void>((resolve) => { wake = resolve; });
        }
      } finally {
        signal?.removeEventListener("abort", onAbort);
        watchListeners.delete(listener);
      }
    },
  });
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
        scope.get(UiTabsService).attach(api);
        mounted.resolve();
      },
    }, { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) });
  },
}).mount("#app");

function deferRead() {
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<MockReadResult>();
  reads.push(() => {
    started.resolve();
    return response.promise;
  });
  return {
    started: started.promise,
    reply(content: string, mtimeMs: number) {
      response.resolve({ content, mtimeMs, size: content.length });
    },
    fail() { response.reject(new Error("Stale read failure")); },
  };
}

export async function open() {
  await scope.ready();
  await mounted.promise;
  deferRead().reply("original", 1);
  await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    path: fileOsPath, preview: false,
  });
}

async function startWatchRead() {
  const read = deferRead();
  (scope.get(UiWorkspaceManagerService) as EditorWorkspace).emit();
  await read.started;
  return read;
}

function snapshot() {
  const doc = scope.get(UiEditorService).getDocument(fileOsPath)!;
  const { content, savedContent, mtimeMs, loading, externalChanged } = doc;
  return { content, savedContent, mtimeMs, loading, externalChanged };
}

function drain() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export async function editDuringAutomaticReload() {
  const read = await startWatchRead();
  scope.get(UiEditorService).updateContent(fileOsPath, "local draft");
  read.reply("disk content", 2);
  await drain();
  return snapshot();
}

export async function manualReload() {
  deferRead().reply("disk content", 2);
  await scope.get(UiEditorService).reloadDocument(fileOsPath);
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
  const doc = scope.get(UiEditorService).getDocument(fileOsPath)!;
  return { ...snapshot(), error: doc.error };
}

export async function replaceOpenFile() {
  deferRead().reply("replacement", 2);
  (scope.get(UiWorkspaceManagerService) as EditorWorkspace).emit("add");
  await drain();
  const doc = scope.get(UiEditorService).getDocument(fileOsPath)!;
  return { ...snapshot(), externalDeleted: doc.externalDeleted };
}

export async function recreateDirtyFile() {
  const editor = scope.get(UiEditorService);
  const workspace = scope.get(UiWorkspaceManagerService) as EditorWorkspace;
  editor.updateContent(fileOsPath, "local draft");
  deferRead().reply("original", 1);
  workspace.emit("add");
  await drain();
  const afterUnchangedAdd = snapshot();
  workspace.emit("unlink");
  await drain();
  const doc = editor.getDocument(fileOsPath)!;
  const wasDeleted = doc.externalDeleted;
  workspace.emit("add");
  await drain();
  return { afterUnchangedAdd, wasDeleted, afterRecreate: { ...snapshot(), externalDeleted: doc.externalDeleted } };
}

export async function deleteWhileReadingReplacement() {
  const read = deferRead();
  let readStarted = false;
  void read.started.then(() => { readStarted = true; });
  const workspace = scope.get(UiWorkspaceManagerService) as EditorWorkspace;
  workspace.emit("add");
  await drain();
  const doc = scope.get(UiEditorService).getDocument(fileOsPath)!;
  workspace.emit("unlink");
  await drain();
  read.reply("already gone", 2);
  await drain();
  return { ...snapshot(), externalDeleted: doc.externalDeleted, readStarted };
}

export async function reloadDuringReplacement(waitForReplacement = true) {
  const editor = scope.get(UiEditorService);
  editor.updateContent(fileOsPath, "local draft");
  const explicit = deferRead();
  const reload = editor.reloadDocument(fileOsPath);
  await explicit.started;
  const replacement = deferRead();
  (scope.get(UiWorkspaceManagerService) as EditorWorkspace).emit("add");
  await drain();
  explicit.reply("original", 1);
  await drain();
  const doc = editor.getDocument(fileOsPath)!;
  const afterReload = {
    content: doc.content, savedContent: doc.savedContent, mtimeMs: doc.mtimeMs, externalChanged: doc.externalChanged,
  };
  if (waitForReplacement) await replacement.started;
  replacement.reply("replacement", 2);
  await drain();
  await reload;
  return { afterReload, after: snapshot() };
}

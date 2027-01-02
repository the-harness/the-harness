import * as monaco from "monaco-editor";
import { createApp, effectScope, h, shallowReactive } from "vue";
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
import { EditorOptionsField, UiEditorService, FileEditorTabDescriptor, DiffEditorTabDescriptor, FileEditorView, DiffEditorView, openFileEditorTab, openDiffEditorTab } from "@harness/ui-editor";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import "dockview-vue/dist/styles/dockview.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
  StateSyncClientService, StreamClientService, UiConfigService, UiNotificationService,
  UiSessionManagerService, UiSessionDigestService, UiStorageService, UiTabsService, UiThemeService,
  UiWorkspaceManagerService, FsService, UiEditorService, UiBreakpointsService,
]);
const disk = new Map<string, string>();
let activeRoot = "";
const toOsPath = (raw: string) =>
  OsFsPath.create({ harnessId: "local" as HarnessId, path: raw });
const toRelative = (fullPath: string): string => {
  const clean = activeRoot.replace(/\/+$/, "");
  return fullPath.startsWith(`${clean}/`) ? fullPath.slice(clean.length + 1) : fullPath.replace(/^\/+/, "");
};
scope.setup(() => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");
  scope.get(FsService).useProvider({
    type: OsFsPath,
    capabilities: () => ({ read: true, write: true, watch: false, listDir: true }),
    stat: async (path) => {
      const text = disk.get(toRelative(path.path)) ?? "";
      return { type: "file", size: text.length, mtimeMs: 1 };
    },
    read: async (path) => {
      const bytes = encoder.encode(disk.get(toRelative(path.path)) ?? "");
      return { bytes, size: bytes.byteLength, mtimeMs: 1, tooLarge: false };
    },
    write: async (path, bytes) => {
      const content = decoder.decode(bytes);
      disk.set(toRelative(path.path), content);
      return { size: bytes.byteLength, mtimeMs: 2 };
    },
  });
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
        scope.get(UiTabsService).attach(api);
        mounted.resolve();
      },
    }, { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) });
  },
}).mount("#app");

export async function open(root: string, kind = "file", content = "Current content\n  second line\n") {
  await scope.ready();
  await mounted.promise;
  activeRoot = root;
  const rootPath = toOsPath(root);
  disk.set("before.txt", "First line\nPrevious line\nThird line\n");
  disk.set("after.txt", content);
  if (kind === "diff") await openDiffEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    original: { path: rootPath.join("before.txt") },
    modified: { path: rootPath.join("after.txt") },
    preview: false,
  });
  else await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), { path: rootPath.join("after.txt"), preview: false });
}

export async function ready() { await monaco.editor.getDiffEditors()[0]?.waitForDiff(); }
const layer = shallowReactive(new Map<string, unknown>());
let configured = false;
export function configure(options: Record<string, unknown>) {
  if (!configured) {
    effectScope().run(() => scope.get(UiConfigService).useLayer("session", layer));
    configured = true;
  }
  layer.set(EditorOptionsField.name, options);
}

function view(side = "modified") {
  const diff = monaco.editor.getDiffEditors()[0];
  return diff ? side === "original" ? diff.getOriginalEditor() : diff.getModifiedEditor()
    : monaco.editor.getEditors().find(editor => editor.getModel()?.uri.path.endsWith("/after.txt"))!;
}

export function editorState(name: string, side = "modified") {
  const editor = view(side);
  return editor.getOption(monaco.editor.EditorOption[name as keyof typeof monaco.editor.EditorOption] as monaco.editor.EditorOption);
}

export function state(root: string) {
  return { content: scope.get(UiEditorService).getDocument(toOsPath(`${root}/after.txt`))!.content };
}

export function suggest() {
  monaco.languages.registerCompletionItemProvider("plaintext", {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      return {
        suggestions: [{
          label: "CurrentCompletion",
          insertText: "CurrentCompletion",
          kind: monaco.languages.CompletionItemKind.Text,
          range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
        }],
      };
    },
  });
}

export function position(line: number, column: number, side = "modified") {
  view(side).setPosition({ lineNumber: line, column });
  view(side).focus();
}

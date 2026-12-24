import * as monaco from "monaco-editor";
import { createApp, effectScope, h } from "vue";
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
const appScope = () => scope;
const disk = new Map<string, string>();
let activeRoot = "";
let unavailableMode: string | undefined;
let readMtime = 1;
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
      return {
        type: "file",
        size: unavailableMode === "large" ? 6 * 1024 * 1024 : text.length,
        mtimeMs: readMtime,
      };
    },
    read: async (path) => {
      const text = disk.get(toRelative(path.path)) ?? "";
      const bytes =
        unavailableMode === "binary"
          ? new Uint8Array([0])
          : unavailableMode === "large"
            ? new Uint8Array(0)
            : encoder.encode(text);
      return {
        bytes,
        size: unavailableMode === "large" ? 6 * 1024 * 1024 : bytes.byteLength,
        mtimeMs: readMtime,
        tooLarge: unavailableMode === "large",
      };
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

export async function open(root: string, kind = "file", unavailable?: string) {
  await scope.ready();
  await mounted.promise;
  activeRoot = root;
  unavailableMode = unavailable;
  readMtime = 1;
  const rootPath = toOsPath(root);
  disk.set("before.txt", "First line\nPrevious line\nThird line\n");
  disk.set("after.txt", "First line\nSecond line\nThird line\n");
  if (kind === "diff") await openDiffEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    original: { path: rootPath.join("before.txt") },
    modified: { path: rootPath.join("after.txt") },
    preview: false,
  });
  else await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), { path: rootPath.join("after.txt"), preview: false });
}

export function correct(_root: string) {
  unavailableMode = undefined;
  readMtime = 2;
  disk.set("after.txt", "Recovered text content\n");
}

export function deleteOriginal(root: string) {
  scope.get(UiEditorService).getDocument(toOsPath(`${root}/before.txt`))!.externalDeleted = true;
}

export function saved() { return disk.get("after.txt"); }
export async function ready() {
  await monaco.editor.getDiffEditors()[0]?.waitForDiff();
}

export function documentState(root: string, side = "after") {
  const document = appScope().get(UiEditorService).getDocument(toOsPath(`${root}/${side}.txt`))!;
  return { loading: document.loading, deleted: document.externalDeleted, content: document.content };
}

export function breakpoint(root: string, detailed = false) {
  const service = appScope().get(UiBreakpointsService);
  service.setSupportedLanguages(["plaintext"]);
  service.upsert([{
    id: "next-ux", path: toOsPath(`${root}/after.txt`), line: 2, column: 1, enabled: true,
    ...(detailed ? { condition: "count > 3", hitCondition: "4", logMessage: "count={count}" } : {}),
  }]);
}

export function unsupportedLanguage(root: string) {
  const service = appScope().get(UiEditorService);
  service.setDocumentLanguage(service.getDocument(toOsPath(`${root}/after.txt`))!, "json");
}

export function breakpointCount() {
  return appScope().get(UiBreakpointsService).breakpoints.value.length;
}

export function blockCursor() {
  const layer = new Map<string, unknown>([
    [EditorOptionsField.name, { cursorStyle: "block", cursorBlinking: "solid" }],
  ]);
  effectScope().run(() => appScope().get(UiConfigService).useLayer("session", layer));
  const editor = monaco.editor.getEditors().find((value) => value.getModel()?.getValue().includes("Second line"))!;
  editor.setPosition({ lineNumber: 2, column: 2 });
  editor.focus();
}

export function cursorStyle() {
  const editor = monaco.editor.getEditors().find((value) => value.getModel()?.getValue().includes("Second line"))!;
  return editor.getOption(monaco.editor.EditorOption.cursorStyle);
}

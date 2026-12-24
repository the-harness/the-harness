import { createApp, h } from "vue";
import { createDescriptor, Scope } from "@harness/di";
import { FsService, OsFsPath } from "@harness/fs";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { UiConfigService } from "@harness/config/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import { PanelHost, UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { FileEditorTabDescriptor, FileEditorView, openFileEditorTab, UiEditorService } from "@harness/ui-editor";
import { wireDirectRpcFsFixture } from "./fs-fixture-helper.ts";
import { DockviewVue, themeDark, type DockviewReadyEvent, type IDockviewPanelProps } from "dockview-vue";
import "dockview-vue/dist/styles/dockview.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
  StateSyncClientService, StreamClientService, UiConfigService, UiNotificationService,
  UiSessionManagerService, UiSessionDigestService, UiStorageService, UiTabsService, UiThemeService,
  UiWorkspaceManagerService, createDescriptor(FsService, { allowFallbackForwarding: true }), UiEditorService,
]);
const fsReady = wireDirectRpcFsFixture(scope, scope.get(UiEditorService));
await scope.ready();
scope.setup(() => scope.get(UiTabsService).useRenderer({
  descriptor: FileEditorTabDescriptor, component: FileEditorView,
}));
const mounted = Promise.withResolvers<void>();
createApp({ setup() {
  provideScope(scope);
  return () => h(DockviewVue, {
    theme: themeDark, style: { height: "100%" },
    onReady: ({ api }: DockviewReadyEvent) => {
      scope.get(UiTabsService).attach(api);
      mounted.resolve();
    },
  }, { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) });
} }).mount("#app");

export async function open(root: string, relativePath: string) {
  const [, harnessId] = await Promise.all([mounted.promise, fsReady]);
  const rootPath = OsFsPath.create({ harnessId, path: root });
  await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    path: rootPath.join(relativePath), preview: false,
  });
}

export function documentState() {
  const document = [...scope.get(UiEditorService).documents.values()][0];
  return document && { loading: document.loading, error: document.error, content: document.content };
}

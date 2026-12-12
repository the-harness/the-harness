import { createApp, h } from "vue";
import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { UiConfigService } from "@harness/ui-config";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { PanelHost, UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { FileEditorTabDescriptor, FileEditorView, openFileEditorTab, UiEditorService } from "@harness/ui-editor";
import { DockviewVue, themeDark, type DockviewReadyEvent, type IDockviewPanelProps } from "dockview-vue";
import "dockview-vue/dist/styles/dockview.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
  StateSyncClientService, StreamClientService, UiConfigService, UiNotificationService,
  UiSessionsService, UiStorageService, UiTabsService, UiWorkbenchService,
  UiWorkspaceService, UiEditorService,
]);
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
      scope.get(UiWorkbenchService).attach(api);
      mounted.resolve();
    },
  }, { "panel-extension": (params: IDockviewPanelProps) => h(PanelHost, { params }) });
} }).mount("#app");

export async function open(root: string, relativePath: string) {
  await mounted.promise;
  await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    root, relativePath, preview: false,
  });
}

export function documentState() {
  const document = [...scope.get(UiEditorService).documents.values()][0];
  return document && { loading: document.loading, error: document.error, content: document.content };
}

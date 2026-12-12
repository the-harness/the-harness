import { Scope } from "@harness/di";
import { ModelFavoritesStateSyncContract } from "@harness/model-favorites/contract";
import { RpcClientService, RpcServerService } from "@harness/rpc";
import { StateSyncClientService, StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { StreamClientService, StreamServerService } from "@harness/stream";
import { dispatchServerCall, dispatchServerStream, RootServerTransport, ServerTransport, TransportClient, type TransportCallOptions } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, ref } from "vue";
import ProviderEditor from "../../../packages/provider-manager/src/ui/ProviderEditor.vue";
import { PiAiCatalogContract } from "@harness/pi-ai/contract";
import { ProviderManagerContract, ProviderManagerStateSyncContract } from "@harness/provider-manager/contract";
import { UiProviderManagerService } from "@harness/provider-manager/ui";
import "virtual:uno.css";
import "../src/style.css";

const discoveries = ref(0);
const serverScope = Scope.createRoot({ id: "server" });
serverScope.provideAll([
  [ServerTransport, RootServerTransport],
  RpcServerService,
  StreamServerService,
  StateSyncServerService,
]);

serverScope.run(() => {
 serverScope.get(RpcServerService).useHandlers(ProviderManagerContract, { save: () => { throw new Error("unused"); }, remove: () => {} });
 serverScope.get(RpcServerService).useHandlers(PiAiCatalogContract, { discover: () => { discoveries.value++; return []; } });
 const stateSync = serverScope.get(StateSyncServerService);
 stateSync.useHandlers(ProviderManagerStateSyncContract, {
   types: () => new SyncedValueHost(ref([])),
   providers: () => new SyncedValueHost(ref([])),
 });
 stateSync.useHandlers(ModelFavoritesStateSyncContract, { models: () => new SyncedValueHost(ref([])) });
});

const rootServer = serverScope.get(ServerTransport) as RootServerTransport;

class ClientTransport extends TransportClient {
  override call(route: string, options?: TransportCallOptions) {
    return dispatchServerCall(rootServer, route, options);
  }
  override stream(route: string, options?: TransportCallOptions) {
    return dispatchServerStream(rootServer, route, options);
  }
}

const uiScope = Scope.createRoot({ id: "ui" });
uiScope.provideAll([
  [TransportClient, ClientTransport],
  RpcClientService,
  StreamClientService,
  StateSyncClientService,
  UiNotificationService,
  UiProviderManagerService,
]);

createApp({
  setup() {
    provideScope(uiScope);
    return () =>
      h("main", { style: "max-width:560px;padding:24px" }, [
        h("h1", "Manual model provider"),
        h(ProviderEditor, {
          type: "anthropic-messages",
          provider: {
            id: "local:manual",
            type: "anthropic-messages",
            name: "Manual",
            config: {
              baseUrl: "https://example.com",
              protocol: "anthropic-messages",
              apiKey: "sk-manual",
              autoDiscover: false,
              models: [],
            },
            revision: "1",
          },
        }),
        h("output", { "aria-label": "Catalog requests" }, `Catalog requests: ${discoveries.value}`),
      ]);
  },
}).mount("#app");

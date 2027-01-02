import { Scope } from "@harness/di";
import { ModelFavoritesStateSyncContract } from "@harness/model-favorites/contract";
import { RpcClientService, RpcServerService } from "@harness/rpc";
import { StateSyncClientService, StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { StreamClientService, StreamServerService } from "@harness/stream";
import { dispatchServerCall, dispatchServerStream, RootServerTransport, ServerTransport, TransportClient, type TransportCallOptions } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, ref } from "vue";
import ProviderModels from "../../../packages/provider-manager/src/ui/ProviderModels.vue";
import "virtual:uno.css";
import "../src/style.css";

const serverScope = Scope.createRoot({ id: "server" });
serverScope.provideAll([
  [ServerTransport, RootServerTransport],
  RpcServerService,
  StreamServerService,
  StateSyncServerService,
]);

serverScope.run(() => {
 const stateSync = serverScope.get(StateSyncServerService);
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
]);

const configured = ref(Array.from({ length: 9 }, (_, i) => ({ id: `model-${i}`, name: `Model ${i}`, contextWindow: 128000, maxTokens: 16000, reasoning: false, vision: false })));
createApp({ setup() { provideScope(uiScope); return () => h("main", { style: "max-width:560px;padding:24px" }, [h("h1", "Provider model catalog"), h(ProviderModels, { modelValue: configured.value, "onUpdate:modelValue": (value: typeof configured.value) => { configured.value = value; }, automatic: false, defaultProtocol: "anthropic-messages", loading: false, error: "" })]); } }).mount("#app");

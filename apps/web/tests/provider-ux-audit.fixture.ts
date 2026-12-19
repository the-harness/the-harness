import { Scope } from "@harness/di";
import { ModelFavoritesRpcContract, ModelFavoritesStateSyncContract } from "@harness/model-favorites/contract";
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

const params = new URLSearchParams(location.search);
const mode = params.get("mode") ?? "manual";
const discoveries = ref(0);
const saves = ref(0);
const stars = ref<string[]>([]);
const catalog = Array.from({ length: 10 }, (_, i) => ({ id: `model-${i}`, name: `Model ${i}`, contextWindow: 128000, maxTokens: 16000, reasoning: false, vision: false }));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const serverScope = Scope.createRoot({ id: "server" });
serverScope.provideAll([
  [ServerTransport, RootServerTransport],
  RpcServerService,
  StreamServerService,
  StateSyncServerService,
]);

await serverScope.ready();
serverScope.run(() => {
 serverScope.get(RpcServerService).useHandlers(ProviderManagerContract, {
   save: async (input) => { saves.value++; if (mode === "saving") await pause(1600); return { ...input, id: input.id ?? "local:audit", revision: "2" }; },
   remove: () => {},
 });
 serverScope.get(RpcServerService).useHandlers(PiAiCatalogContract, {
   discover: async (input) => {
     discoveries.value++;
     if (mode === "race" || mode === "loading") await pause(1000);
     return input.baseUrl.includes("changed") ? [{ ...catalog[0]!, id: "changed", name: "Changed model" }] : catalog;
   },
 });
 serverScope.get(RpcServerService).useHandlers(ModelFavoritesRpcContract, { set: ({model, starred}) => { stars.value = starred ? [...stars.value, model.id] : stars.value.filter((id) => id !== model.id); } });
 const stateSync = serverScope.get(StateSyncServerService);
 stateSync.useHandlers(ProviderManagerStateSyncContract, {
   types: () => new SyncedValueHost(ref([{ type: "openai-completions", name: "OpenAI Chat Completions" }])),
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

await uiScope.ready();

createApp({ setup() {
  provideScope(uiScope);
  return () => h("main", { style: "max-width:620px;padding:24px" }, [
    h("h1", "Synthetic provider UX audit"),
    h(ProviderEditor, { type: "openai-completions", provider: mode === "new" ? undefined : { id: "local:audit", type: "openai-completions", name: "Audit Provider", config: { baseUrl: "https://audit.example.com", protocol: "openai-completions", ...(mode === "public" ? {} : { apiKey: "sk-saved" }), autoDiscover: ["race", "public"].includes(mode), models: mode === "filter" || mode === "saving" ? catalog : [] }, revision: "1" } }),
    h("output", { "aria-label": "Catalog requests" }, `Catalog requests: ${discoveries.value}`),
    h("output", { "aria-label": "Provider saves", style: "display:block" }, `Provider saves: ${saves.value}`),
    h("output", { "aria-label": "Saved stars", style: "display:block" }, JSON.stringify(stars.value)),
  ]);
} }).mount("#app");

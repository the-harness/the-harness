import { Scope } from "@harness/di";
import { ModelFavoritesRpcContract, ModelFavoritesStateSyncContract, type ModelFavorite } from "@harness/model-favorites/contract";
import { PiAiCatalogContract } from "@harness/pi-ai/contract";
import {
  ProviderManagerContract,
  ProviderManagerStateSyncContract,
  RemoteHostProvidersContract,
  RemoteHostProvidersStateSyncContract,
  type ConfiguredProviderInfo,
  type RemoteHostProviderSummary,
} from "@harness/provider-manager/contract";
import { UiProviderManagerService } from "@harness/provider-manager/ui";
import { ModelSelectionStateSyncContract } from "@harness/model-selection/contract";
import { RpcClientService, RpcServerService } from "@harness/rpc";
import { StateSyncClientService, StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { StreamClientService, StreamServerService } from "@harness/stream";
import { dispatchServerCall, dispatchServerStream, RootServerTransport, ServerTransport, TransportClient, type TransportCallOptions } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";
import { createApp, h, ref } from "vue";
import ProviderEditor from "../../../packages/provider-manager/src/ui/ProviderEditor.vue";
import ModelProvidersPanel from "../../../packages/provider-manager/src/ui/ModelProvidersPanel.vue";
import "virtual:uno.css";
import "../src/style.css";

const mode = new URLSearchParams(location.search).get("mode") ?? "editor";
const catalog = Array.from({ length: 10 }, (_, i) => ({ id: `model-${i}`, name: `Model ${i}`, contextWindow: 128000, maxTokens: 16000, reasoning: false, vision: false }));
if (mode === "narrow") catalog[0] = { ...catalog[0]!, id: "organization/research-model-preview-with-a-very-long-version-name", name: "Research model for advanced analysis and long conversations" };
const providers = ref<ConfiguredProviderInfo[]>([
  { id: "local:first", type: "openai-completions", name: "First Provider", config: { baseUrl: "https://first.example.com", protocol: "openai-completions", apiKey: "sk-first", autoDiscover: false, models: catalog }, revision: "1" },
  { id: "local:second", type: "openai-completions", name: "Second Provider", config: { baseUrl: "https://second.example.com", protocol: "openai-completions", autoDiscover: false, models: [catalog[0]!] }, revision: "1" },
]);
const hosts = ref<RemoteHostProviderSummary[]>(["First", "Second"].map((name, index) => ({ id: `remote:${index}`, hostProviderId: `host:${index}`, name: `${name} Host`, modelCount: 1, execution: "remote", configurable: true })));
const saves = ref(0);
const savedModels = ref<string[]>([]);
const discoveries = ref(0);
let partialFailure = true;
void partialFailure;
export function repairSources() { partialFailure = false; }
const removals = ref(0);
const executions = ref(0);
const favorites = ref<ModelFavorite[]>([]);
const revision = ref("1");
const saved = ref(false);
let finishOperation: (() => void) | undefined;
const waitForOperation = () => new Promise<void>((resolve) => { finishOperation = resolve; });
export function finish() { finishOperation?.(); }

const server = Scope.createRoot({ id: "server" });
server.provideAll([[ServerTransport, RootServerTransport], RpcServerService, StreamServerService, StateSyncServerService]);
await server.ready();
server.run(() => {
  const rpc = server.get(RpcServerService);
  rpc.useHandlers(ProviderManagerContract, {
    save: async (input) => {
      saves.value++;
      savedModels.value = ((input.config.models as { id: string }[] | undefined) ?? []).map(({ id }) => id);
      const next: ConfiguredProviderInfo = { id: input.id ?? "local:new", type: input.type, name: input.name, config: input.config, revision: "2" };
      providers.value = [...providers.value.filter((provider) => provider.id !== next.id), next];
      return next;
    },
    remove: async ({ id }) => {
      removals.value++;
      providers.value = providers.value.filter((provider) => provider.id !== id);
    },
  });
  rpc.useHandlers(PiAiCatalogContract, {
    discover: async () => {
      discoveries.value++;
      if (mode === "loading" && discoveries.value > 1) {
        await waitForOperation();
        return [{ ...catalog[0]!, id: "upcoming", name: "Upcoming model" }];
      }
      return catalog;
    },
  });
  rpc.useHandlers(RemoteHostProvidersContract, {
    list: () => hosts.value,
    setExecution: () => {},
  });
  rpc.useHandlers(ModelFavoritesRpcContract, { set: ({ model, starred }) => {
    favorites.value = starred ? [...favorites.value, model] : favorites.value.filter((item) => item.id !== model.id);
  } });
  const sync = server.get(StateSyncServerService);
  const sharedRevision = new SyncedValueHost(revision);
  const providerTypes = new SyncedValueHost([{ type: "openai-completions", name: "OpenAI Chat Completions" }]);
  const providerList = new SyncedValueHost(providers);
  const stars = new SyncedValueHost(favorites);
  const emptyModels = new SyncedValueHost([]);
  sync.useHandlers(ModelFavoritesStateSyncContract, { models: () => stars });
  sync.useHandlers(ProviderManagerStateSyncContract, { types: () => providerTypes, providers: () => providerList });
  sync.useHandlers(RemoteHostProvidersStateSyncContract, { revision: () => sharedRevision });
  sync.useHandlers(ModelSelectionStateSyncContract, { models: () => emptyModels });
});
const rootServer = server.get(ServerTransport) as RootServerTransport;
class ClientTransport extends TransportClient {
  override call(route: string, options?: TransportCallOptions) { return dispatchServerCall(rootServer, route, options); }
  override stream(route: string, options?: TransportCallOptions) { return dispatchServerStream(rootServer, route, options); }
}
const ui = Scope.createRoot({ id: "ui" });
ui.provideAll([[TransportClient, ClientTransport], RpcClientService, StreamClientService, StateSyncClientService, UiNotificationService, UiSettingsService, UiProviderManagerService]);
await ui.ready();
ui.run(() => {
  const catalogRpc = ui.get(RpcClientService).use(PiAiCatalogContract);
  ui.get(UiProviderManagerService).use("openai-completions", {
    baseUrlRequired: true,
    defaultConfig: { autoDiscover: true, protocol: "openai-completions" },
    discover: ({ baseUrl, apiKey, signal }) =>
      catalogRpc.discover({ protocol: "openai-completions", baseUrl, apiKey }, signal),
  });
});
createApp({ setup() {
  provideScope(ui);
  return () => h("main", { style: "max-width:620px;padding:24px" }, [
    h("h1", "Model settings regression audit"),
    mode.startsWith("panel") ? h(ModelProvidersPanel) : h(ProviderEditor, {
      type: "openai-completions",
      provider: mode === "new" ? undefined : mode === "loading" ? { ...providers.value[0]!, config: { ...providers.value[0]!.config, autoDiscover: true, models: [] } } : providers.value[0],
      onSaved: () => { saved.value = true; },
    }),
    h("output", { "aria-label": "Provider saves", style: "display:block" }, String(saves.value)),
    h("output", { "aria-label": "Provider removals", style: "display:block" }, String(removals.value)),
    h("output", { "aria-label": "Execution changes", style: "display:block" }, String(executions.value)),
    h("output", { "aria-label": "Saved", style: "display:block" }, String(saved.value)),
    h("output", { "aria-label": "Saved models", style: "display:block" }, JSON.stringify(savedModels.value)),
    h("output", { "aria-label": "Saved favorites", style: "display:block" }, JSON.stringify(favorites.value.map(({ id }) => id))),
    h(NotificationCenter),
  ]);
} }).mount("#app");

import { ChatModelsStateSyncContract, ChatRpcContract } from "@harness/chat-session/contract";
import {
  ModelProvidersContract,
  ModelProvidersStateSyncContract,
  RemoteHostProvidersContract,
  RemoteHostProvidersStateSyncContract,
  type RemoteExecutionTarget,
  type RemoteHostProviderSummary,
} from "@harness/configured-model-providers/contract";
import { createRootScope } from "@harness/di";
import { ModelFavoritesRpcContract, ModelFavoritesStateSyncContract } from "@harness/model-favorites/contract";
import { RpcClientService, RpcServerService } from "@harness/rpc";
import { StateSyncClientService, StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { StreamClientService, StreamServerService } from "@harness/stream";
import { RootServerTransport, ServerTransport, Transport } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";
import { createApp, h, ref } from "vue";
import ModelPicker from "../../../packages/configured-model-providers/src/ui/ModelPicker.vue";
import ModelProvidersPanel from "../../../packages/configured-model-providers/src/ui/ModelProvidersPanel.vue";
import "virtual:uno.css";
import "../src/style.css";

const serverScope = createRootScope({ id: "server" });
serverScope.provideAll([
  [ServerTransport, RootServerTransport],
  RpcServerService,
  StreamServerService,
  StateSyncServerService,
]);

const hostProviders = ref<RemoteHostProviderSummary[]>([
  {
    id: "remote-host:local:host-openai",
    hostProviderId: "local:host-openai",
    name: "Host OpenAI",
    baseUrl: "https://api.example.com/v1",
    modelCount: 1,
    execution: "remote",
    configurable: true,
  },
]);
const models = [
  {
    id: "local:my-remote/local-m1",
    provider: "local:my-remote",
    name: "Local Model",
    contextWindow: 64_000,
    maxTokens: 2048,
    reasoning: false,
  },
  {
    id: "remote-host:local:host-openai/gpt-4o",
    provider: "remote-host:local:host-openai",
    name: "GPT-4o",
    contextWindow: 128_000,
    maxTokens: 4096,
    reasoning: false,
  },
];

serverScope.run(() => {
  const hostRevisionRef = ref("1");
  const hostRevision = new SyncedValueHost(hostRevisionRef);
  const emptyRevision = new SyncedValueHost(ref("1"));
  const emptyFavorites = new SyncedValueHost(ref([]));
  const rpc = serverScope.get(RpcServerService);
  const stateSync = serverScope.get(StateSyncServerService);

  stateSync.useHandlers(ModelProvidersStateSyncContract, { revision: () => emptyRevision });
  stateSync.useHandlers(RemoteHostProvidersStateSyncContract, { revision: () => hostRevision });
  stateSync.useHandlers(ChatModelsStateSyncContract, { revision: () => emptyRevision });
  stateSync.useHandlers(ModelFavoritesStateSyncContract, { models: () => emptyFavorites });

  rpc.useHandlers(ModelProvidersContract, {
    list: () => [],
    save: () => {
      throw new Error("unused");
    },
    remove: () => {},
    discover: async () => [],
  });

  rpc.useHandlers(RemoteHostProvidersContract, {
    list: () => hostProviders.value,
    setExecution: async ({ id, execution }: { id: string; execution: RemoteExecutionTarget }) => {
      hostProviders.value = hostProviders.value.map((item) =>
        item.id === id ? { ...item, execution } : item,
      );
      hostRevisionRef.value = String(Number(hostRevisionRef.value) + 1);
    },
  });

  rpc.useHandlers(ChatRpcContract, {
    listModels: async () => models,
  } as never);

  rpc.useHandlers(ModelFavoritesRpcContract, {
    toggle: async () => {},
  } as never);
});

const rootServer = serverScope.get(ServerTransport) as RootServerTransport;

class ClientTransport extends Transport {
  override call(path: string, body?: string | Uint8Array | ReadableStream<Uint8Array>, signal?: AbortSignal) {
    return rootServer.handleCall([], path.replace(/^\/rpc\//, ""), body, signal ?? new AbortController().signal);
  }
  override stream(path: string, body?: string | Uint8Array | ReadableStream<Uint8Array>, signal?: AbortSignal) {
    return rootServer.handleStream([], path, body, signal ?? new AbortController().signal);
  }
}

const uiScope = createRootScope({ id: "ui" });
uiScope.provideAll([
  [Transport, ClientTransport],
  RpcClientService,
  StreamClientService,
  StateSyncClientService,
  UiNotificationService,
  UiSettingsService,
]);

const selectedModel = ref(models[0]!.id);

createApp({
  setup() {
    provideScope(uiScope);
    return () => [
      h(ModelProvidersPanel),
      h(ModelPicker, {
        models,
        modelValue: selectedModel.value,
        "onUpdate:modelValue": (v: string) => {
          selectedModel.value = v;
        },
      }),
    ];
  },
}).mount("#app");

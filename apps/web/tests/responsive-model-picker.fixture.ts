import { brand } from "@harness/brand";
import type { Scope } from "@harness/di";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { ChatModel } from "@harness/model-selection/types";
import { scopeKey } from "@harness/ui-di";
import { createApp, h, provide, ref } from "vue";
import ModelPicker from "../../../packages/model-selection/src/ui/ModelPicker.vue";
import "virtual:uno.css";
import "../src/style.css";

const favorites = ref([]);
const revision = ref("1");
const selection = ref<ModelId>(brand<ModelId>("reasoning"));
const models: ChatModel[] = [
  { id: brand<ModelId>("reasoning"), provider: brand<ModelProviderId>("fixture"), name: "Reasoning model", reasoning: ["off", "low", "medium", "high", "xhigh"], defaultReasoning: "high" },
  { id: brand<ModelId>("plain"), provider: brand<ModelProviderId>("fixture"), name: "Plain model" },
];
const services: Record<string, unknown> = {
  StateSyncClientService: { use: (contract: { namespace: string }) => contract.namespace === "modelFavorites" ? { models: favorites } : { revision } },
  RpcClientService: { use: () => ({ list: async () => [], set: async () => {} }) },
  UiNotificationService: { error: console.error },
};
const scope = { get: (id: { name: string }) => services[id.name], getOptional: (id: { name: string }) => services[id.name] } as unknown as Scope;
export function mount() {
  createApp({ setup() {
    provide(scopeKey, scope);
    return () => h("main", { style: "position:fixed;inset:0;display:flex;align-items:flex-end;padding:12px" }, [
      h(ModelPicker, { models, modelValue: selection.value, "onUpdate:modelValue": (value: ModelId) => { selection.value = value; } }),
    ]);
  } }).mount("#app");
}

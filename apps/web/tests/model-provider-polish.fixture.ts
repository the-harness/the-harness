import type { Scope } from "@harness/di";
import type { ChatPreset, AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { AcpModeField } from "@harness/acp-coding-agent/types";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { ChatModel } from "@harness/model-selection/types";
import type { SessionId } from "@harness/session-manager/types";
import { SessionDigest } from "@harness/session-digest/types";
import { scopeKey } from "@harness/ui-di";
import { computed, createApp, h, nextTick, provide, ref, shallowRef } from "vue";
import ModelPicker from "../../../packages/model-selection/src/ui/ModelPicker.vue";
import ProviderEditor from "../../../packages/provider-manager/src/ui/ProviderEditor.vue";
import ModelProvidersPanel from "../../../packages/provider-manager/src/ui/ModelProvidersPanel.vue";
import AgentPresetHeaderSelector from "../../../packages/agent-preset/src/ui/AgentPresetHeaderSelector.vue";
import AcpModePicker from "../../../packages/configured-acp-agents/src/ui/AcpModePicker.vue";
import AcpAgentEditor from "../../../packages/configured-acp-agents/src/ui/AcpAgentEditor.vue";
import "virtual:uno.css";
import "../src/style.css";

const favorites = ref<{ id: string; provider: string }[]>([]);
const revision = ref("1");
const selectedModel = ref<ModelId>(brand<ModelId>("alpha"));
const models = ref<ChatModel[]>([
  { id: brand<ModelId>("alpha"), provider: brand<ModelProviderId>("local:fixture"), name: "Alpha", reasoning: ["off", "high"], defaultReasoning: "high" },
  { id: brand<ModelId>("beta"), provider: brand<ModelProviderId>("local:fixture"), name: "Beta" },
]);
const sessionId = ref(brand<SessionId>("first"));
const presetId = ref(brand<AgentPresetId>("first"));
const preset = ref<ChatPreset>({ id: brand<AgentPresetId>("first"), name: "First agent", modes: [{ id: "code", name: "Code", description: "Apply changes" }, { id: "plan", name: "Plan", description: "Review changes" }] });
const sessions = shallowRef(["first", "second"].map(id => ({ id: brand<SessionId>(id), meta: new SessionDigest() })));
const agentError = ref("");
const quotaLoading = ref(false);
const saveCount = ref(0);
const starCount = ref(0);
let finishStar: (() => void) | undefined;
let finishDiscovery: (() => void) | undefined;
const presetsLoaded = ref(false);
let failHosts = false;
let mode = "picker";
const longName = "AProviderNameWithoutAnyBreaks".repeat(9);
const catalog = [{ id: "model", name: "Fixture model", contextWindow: 128000, maxTokens: 16000, reasoning: false, vision: false }];

const provider = {
  id: "local:fixture",
  type: "openai-completions",
  name: "Fixture provider",
  revision: "1",
  config: {
    baseUrl: "https://fixture.example.com",
    protocol: "openai-completions" as const,
    autoDiscover: false,
    apiKey: "sk-fixture",
    models: catalog,
  },
};
const agent = { id: "agy", name: "Fixture agent", command: "agy", args: [], permissionMode: "ask" as const, revision: "1" };
const activePreset = {
  preset: presetId,
  presets: computed(() => mode === "preset-pending" && !presetsLoaded.value
    ? []
    : [preset.value, { id: "second", name: "Second agent" }]),
  selectedPreset: computed(() => preset.value),
  isPresetLocked: ref(false),
};
const rpc = { use(contract: { namespace: string }) {
  if (contract.namespace === "providerManager") return {
    save: async (input: unknown) => { saveCount.value++; return { ...provider, ...(input as object) }; },
    remove: async () => {},
  };
  if (contract.namespace === "piAiCatalog") return {
    discover: async () => catalog,
  };
  if (contract.namespace === "remoteHostProviders") return {
    list: async () => { if (failHosts) throw new Error("Host providers unavailable"); return [{ id: "host:fixture", hostProviderId: "fixture", name: "Host provider", execution: "host", modelCount: 1, configurable: true }]; },
  };
  if (contract.namespace === "modelFavorites") return { set: async ({ model, starred }: { model: { id: string; provider: string }; starred: boolean }) => {
    starCount.value++;
    if (mode === "star-pending") await new Promise<void>(resolve => { finishStar = resolve; });
    favorites.value = starred ? [...favorites.value, model] : favorites.value.filter(item => item.id !== model.id);
  } };
  return { listModels: async () => models.value };
} };
const services: Record<string, unknown> = {
  RpcClientService: rpc,
  StateSyncClientService: { use: (contract: { namespace: string }) => contract.namespace === "modelFavorites" ? { models: favorites } : contract.namespace === "modelSelection" ? { models } : contract.namespace === "providerManager" ? { types: ref([{ type: "openai-completions", name: "OpenAI Chat Completions" }]), providers: ref([provider]) } : { revision } },
  UiProviderManagerService: {
    types: ref([{ type: "openai-completions", name: "OpenAI Chat Completions" }]),
    providers: ref([provider]),
    contributions: new Map(),
    save: async (input: unknown) => { saveCount.value++; return { ...provider, ...(input as object) }; },
    remove: async () => {},
  },
  UiNotificationService: { success: () => {}, error: () => {} },
  UiSettingsService: { open: () => {} },
  UiAgentPresetService: {
    ...activePreset,
    forSession: () => activePreset,
  },
  UiSessionManagerService: { sessions },
  UiSessionDigestService: {
    get: (id: SessionId) => sessions.value.find(item => item.id === id)?.meta ?? new SessionDigest(),
  },
};
const scope = { get: (id: { name: string }) => services[id.name], getOptional: (id: { name: string }) => services[id.name] } as unknown as Scope;

export function mount(nextMode: string) {
  mode = nextMode;
  failHosts = mode === "hosts-error";
  createApp({ setup() {
    provide(scopeKey, scope);
    return () => h("main", { style: "max-width:620px;padding:20px;margin:auto;min-width:0" }, [
      h("h1", "Model and provider interaction audit"),
      mode.startsWith("picker") ? h("div", { style: "margin-top:260px" }, [h(ModelPicker, { models: models.value, modelValue: selectedModel.value, sessionId: sessionId.value, "onUpdate:modelValue": (id: ModelId) => selectedModel.value = id })]) :
      mode.startsWith("preset") ? h(AgentPresetHeaderSelector, { sessionId: sessionId.value }) :
      mode === "modes" ? h(AcpModePicker, { sessionId: sessionId.value }) :
      mode.startsWith("acp") ? h(AcpAgentEditor, { agent: mode === "acp-create" ? undefined : mode === "acp-long" ? { ...agent, name: longName } : agent, quota: { groups: [{ name: "Fixture", buckets: [{ id: "limit", window: "Weekly", remainingPercent: 80 }] }] }, quotaLoading: quotaLoading.value, error: agentError.value, onSave: () => saveCount.value++ }) :
      mode.startsWith("hosts") ? h(ModelProvidersPanel) :
      h(ProviderEditor, { type: "openai-completions", provider: mode === "provider-long" ? { ...provider, name: longName } : provider }),
      h("input", { "aria-label": "New conversation composer", style: "display:block;margin-top:20px" }),
      h("output", { "aria-label": "Provider saves" }, String(saveCount.value)),
      h("output", { "aria-label": "Star requests" }, String(starCount.value)),
      h("output", { "aria-label": "Selected model" }, selectedModel.value),
      h("output", { "aria-label": "Selected mode" }, sessions.value.find(item => item.id === sessionId.value)?.meta.get(AcpModeField) ?? "default"),
    ]);
  } }).mount("#app");
}

export function finishFavorite() { finishStar?.(); }
export function finishPresetDiscovery() { presetsLoaded.value = true; finishDiscovery?.(); }
export function errorAgent() { agentError.value = "Agent could not be saved"; }
export function refreshQuota() { quotaLoading.value = true; }
export function repairHosts() { failHosts = false; }
export function loseHosts() { failHosts = true; revision.value = "2"; }
export async function switchSession() { sessionId.value = brand<SessionId>("second"); await nextTick(); document.querySelector<HTMLInputElement>('[aria-label="New conversation composer"]')?.focus(); }
export function expandModels() { models.value = [...Array.from({ length: 24 }, (_, i) => ({ id: `extra-${i}`, provider: "local:fixture", name: `Extra ${i}` })), ...models.value]; }

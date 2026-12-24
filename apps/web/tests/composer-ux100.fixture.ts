import type { Scope } from "@harness/di";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import type { ChatPreset, AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { AcpModeField } from "@harness/acp-coding-agent/types";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { ChatModel } from "@harness/model-selection/types";
import type { SessionId } from "@harness/session-manager/types";
import { SessionDigest } from "@harness/session-digest/types";
import { ImageRpcContract } from "@harness/image-storage/contract";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { ModelFavoritesStateSyncContract } from "@harness/model-favorites/contract";
import { RemoteHostProvidersContract } from "@harness/provider-manager/contract";
import { UiProviderManagerService } from "@harness/provider-manager/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { ChatComposer, ChatComposerToolbarLeftSlot, UiComposerService } from "../../../packages/chat-composer/src/ui/index.ts";
import { UiSlashCommandsService } from "../../../packages/slash-commands/src/ui/index.ts";
import { scopeKey } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { computed, createApp, h, provide, ref, shallowRef } from "vue";
import ModelPicker from "../../../packages/model-selection/src/ui/ModelPicker.vue";
import AcpModePicker from "../../../packages/acp-coding-agent/src/ui/AcpModePicker.vue";
import "virtual:uno.css";
import "../src/style.css";

const sessionId = ref<SessionId>(brand<SessionId>("first"));
const preset = ref<ChatPreset>({ id: brand<AgentPresetId>("acp"), name: "ACP agent", description: "ACP agent", icon: { src: "" } });
const acpModes = ref<Record<string, { readonly modes: readonly { readonly id: string; readonly name: string; readonly description?: string }[]; readonly defaultModeId?: string }>>({
  acp: { modes: [{ id: "code", name: "Code" }, { id: "plan", name: "Plan", description: "Review and propose changes" }], defaultModeId: "code" },
  other: { modes: [{ id: "other-code", name: "Other Code" }] },
});
const sessions = shallowRef(["first", "second"].map(id => ({ id, digest: new SessionDigest() })));
const models = ref<ChatModel[]>([{ id: brand<ModelId>("alpha"), name: "Model Alpha", provider: brand<ModelProviderId>("configured-one") }, { id: brand<ModelId>("beta"), name: "Model Beta", provider: brand<ModelProviderId>("configured-two") }]);
const modelId = ref<ModelId>(brand<ModelId>("alpha"));
const revision = ref("");
const draft = shallowRef<readonly (TextBlock | ImageBlock)[]>([]);
const queue = shallowRef<UserMessage[]>([]);
const pending = shallowRef<UserMessage[]>([]);
const notices = ref<string[]>([]);
let executions = 0;
let retryUploads = false;
let deferUploads = false;
const uploads = new Map<string, (value: { id: string; mimeType: string; filename: string }) => void>();
const firstPixel = "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQklEQVR4nO3OQQ0AIAwAsYlDEMrRgAuOR5MK6Jy9vjL5QEhISKgeCAkJCdUDISEhoXogJCQkVA+EhISE6oGQkNBjF3qrstMAadhCAAAAAElFTkSuQmCC";
const secondPixel = "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQklEQVR4nO3OQQ0AIAwAsblDFIpxgQuOR5MK6Kx9vjL5QEhISKgeCAkJCdUDISEhoXogJCQkVA+EhISE6oGQkNBjFyaJA+K5MuNNAAAAAElFTkSuQmCC";
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYfcAAAAASUVORK5CYII=";
const favorites = ref<readonly { id: string; provider: string }[]>([]);
const composer = { draft, send: async () => {}, steer: async () => {} } as unknown as UiComposerService;
const queues = {
  pending,
  queue,
  isInputInOptimisticWindow: () => false,
  remove: (_t: unknown, id: string) => { queue.value = queue.value.filter(item => item.id !== id); },
  move: (_f: unknown, _t: unknown, ids: readonly string[], beforeId: string | null) => {
    const idx = queue.value.findIndex(item => item.id === ids[0]);
    if (idx === -1) return;
    const next = [...queue.value];
    const [moved] = next.splice(idx, 1);
    const targetIdx = beforeId ? next.findIndex(item => item.id === beforeId) : -1;
    next.splice(targetIdx === -1 ? next.length : targetIdx, 0, moved!);
    queue.value = next;
  },
};
let deferNames = false;
void deferNames;
const nameRequests: ((items: { id: string; name: string }[]) => void)[] = [];
const rpc = { use(contract: unknown) {
  if (contract === RemoteHostProvidersContract) return { list: async () => [] };
  if (contract === ImageRpcContract) return {
    upload: async (input: { filename: string }) => {
      if (deferUploads) return new Promise(resolve => uploads.set(input.filename, resolve));
      if (retryUploads) return { id: "a".repeat(64) + ".png", mimeType: "image/png", filename: "retry.png" };
      throw new Error("Fixture upload rejected");
    },
    read: async ({ id }: { id: string }) => ({
      data: Uint8Array.from(atob(id.startsWith("b") ? secondPixel : id.startsWith("c") ? firstPixel : pixel), c => c.charCodeAt(0)),
      mimeType: "image/png",
    }),
  };
  return { set: async () => {} };
} };
const stateSync = { use(contract: unknown) { return contract === ModelFavoritesStateSyncContract ? { models: favorites } : { revision: ref(""), modes: acpModes }; } };
const activePreset = { selectedPreset: computed(() => preset.value), isPresetLocked: ref(false) };
const providerManager = { providers: computed(() => [{ id: "configured-one", name: "Research Lab" }, { id: "configured-two", name: "Production Team" }]) };
const commands = ref([{ name: "a-very-long-command-name-that-should-fit-within-a-narrow-composer", description: "Inspect the current project", argumentHint: "<a-long-required-path-and-another-argument>", requiresArgs: true, execute: () => {} }, { name: "short-command", description: "Second suggestion", argumentHint: "", requiresArgs: true, execute: () => {} }]);
const services = new Map<unknown, unknown>([
  [UiProviderManagerService, providerManager],
  [RpcClientService, rpc], [StateSyncClientService, stateSync],
  [UiNotificationService, { error: (message: string) => notices.value.push(message) }],
  [UiAgentPresetService, { selectedPreset: computed(() => preset.value), forSession: () => activePreset }],
  [UiSessionManagerService, { sessions }],
  [UiSessionDigestService, { get: (id: SessionId) => sessions.value.find(item => item.id === id)?.digest ?? new SessionDigest() }],
  [UiComposerService, composer],
  [UiSlashCommandsService, { commands }],
  [UiChatQueueService, queues],
]);
const scope = { get: (id: unknown) => services.get(id), getOptional: (id: unknown) => services.get(id) } as Scope;
const mode = new URLSearchParams(location.search).get("mode") ?? "composer";
createApp({ setup() {
  provide(scopeKey, scope);
  ChatComposerToolbarLeftSlot.use(AcpModePicker);
  return () => h("main", { style: "height:100vh;display:flex;flex-direction:column;justify-content:flex-end;padding:16px;container-type:size;min-width:0" }, [
    mode === "models" ? h(ModelPicker, { models: models.value, modelValue: modelId.value, sessionId: sessionId.value, "onUpdate:modelValue": (id: ModelId) => modelId.value = id }) : h(ChatComposer, { sessionId: sessionId.value }),
    h("output", { "aria-label": "Selected mode" }, sessions.value.find(item => item.id === sessionId.value)?.meta.get(AcpModeField) ?? "default"),
    h("output", { "aria-label": "Notifications" }, notices.value.join("\n")),
  ]);
} }).mount("#app");

export function longMode() { acpModes.value = { ...acpModes.value, [preset.value.id]: { modes: [{ id: "code", name: "An extremely long agent operation mode for comprehensive implementation and validation" }] } }; }
export function invalidDefault() { acpModes.value = { ...acpModes.value, [preset.value.id]: { ...acpModes.value[preset.value.id]!, defaultModeId: "removed" } }; }
export function switchSession() { sessionId.value = brand<SessionId>("second"); document.querySelector<HTMLTextAreaElement>("textarea")?.focus(); }
export function switchPreset() { preset.value = { id: brand<AgentPresetId>("other"), name: "Other agent", description: "Other agent", icon: { src: "" } }; document.querySelector<HTMLTextAreaElement>("textarea")?.focus(); }
export function addQueue() { queue.value = ["First queued message", "Second queued message", "Third queued message"].map(text => UserMessage.create({ content: [TextBlock.create({ text })] })); }
export function queueTexts() { return queue.value.map(item => (item.content[0] as TextBlock).text); }

export function deferProviderNames() { deferNames = true; revision.value = "first-refresh"; }
export function refreshProviderNames() { revision.value = "second-refresh"; }
export function providerRequestCount() { return nameRequests.length; }
export function resolveNewProviderNames() { nameRequests[1]?.([{ id: "configured-one", name: "Latest Research Lab" }]); }
export function resolveOldProviderNames() { nameRequests[0]?.([{ id: "configured-one", name: "Old Research Lab" }]); }

export function shrinkCommands() { commands.value = commands.value.slice(0, 1); }
export function manyCommands() { commands.value = Array.from({ length: 35 }, (_, index) => ({ name: `keep-${index}`, description: "Matching command", argumentHint: "", requiresArgs: true, execute: () => { executions++; } })); }
export function argumentCommand() { commands.value = [{ name: "needs-args", description: "Requires a project path", argumentHint: "<path>", requiresArgs: true, execute: () => { executions++; } }]; }
export function executionCount() { return executions; }
export function allowUploads() { retryUploads = true; }
export function smallModels() { models.value = Array.from({ length: 12 }, (_, index) => ({ id: brand<ModelId>(`model-${index}`), name: `Model ${index}`, provider: brand<ModelProviderId>("configured-one"), reasoning: ["off", "low", "high", "max"], defaultReasoning: "high" })); modelId.value = brand<ModelId>("model-0"); }

export function holdUploads() { deferUploads = true; }
export function finishSecondUpload() { uploads.get("second.png")?.({ id: "b".repeat(64) + ".png", mimeType: "image/png", filename: "second.png" }); }
export function finishFirstUpload() { uploads.get("first.png")?.({ id: "c".repeat(64) + ".png", mimeType: "image/png", filename: "first.png" }); }
export function draftImageNames() { return draft.value.filter(block => block instanceof ImageBlock).map(image => image.filename); }

export function uploadRequestCount() { return uploads.size; }

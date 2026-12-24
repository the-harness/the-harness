<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: List, InputBox, Toolbar. Adaptation: read-only catalog list matching ModelPicker single-line metrics and capability icons, 1-line manual model quick-add, inline stars, and readable narrow rows. -->
<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, useTemplateRef } from "vue";
import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import {
  ConfiguredModelSchema,
  type ConfiguredModel,
} from "../contract.ts";
import {
  ModelFavoritesRpcContract,
  ModelFavoritesStateSyncContract,
} from "@harness/model-favorites/contract";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { Button, IconButton, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";

const props = defineProps<{
  providerId?: ModelProviderId;
  discovered?: readonly ConfiguredModel[];
  automatic: boolean;
  canDiscover?: boolean;
  defaultProtocol: string;
  loading: boolean;
  error: string;
}>();
const emit = defineEmits<{ fetch: [] }>();
const models = defineModel<ConfiguredModel[]>({ required: true });
const pendingStars = defineModel<ModelId[]>("pendingStars", { default: () => [] });

const rpcClient = useService(RpcClientService);
const notifications = useService(UiNotificationService);
const favoritesRpc = rpcClient.use(ModelFavoritesRpcContract);
const favorites = useService(StateSyncClientService).use(ModelFavoritesStateSyncContract).models;
const togglingStars = reactive(new Set<ModelId>());
const starsReady = computed(() => !props.providerId || favorites.value !== undefined);

const modelSearch = ref("");
const quickAdding = defineModel<boolean>("adding", { default: false });
const quickAddId = ref("");
const quickAddError = ref("");
const quickAddErrorId = useId();
const quickAddInput = useTemplateRef("quickAddInput");
const addModelButton = useTemplateRef("addModelButton");

const protocolLabels: Record<string, string> = {
  "openai-completions": "Completions",
  "openai-responses": "Responses",
  "anthropic-messages": "Anthropic",
  "azure-openai-responses": "Azure",
  "google-generative-ai": "Gemini",
  "google-vertex": "Vertex AI",
  "bedrock-converse-stream": "Bedrock",
  "mistral-conversations": "Mistral",
  deepseek: "DeepSeek",
};

function effectiveProtocol(model: Pick<ConfiguredModel, "protocolOverride">): string {
  return model.protocolOverride ?? props.defaultProtocol;
}

function protocolLabel(model: Pick<ConfiguredModel, "protocolOverride">): string {
  const protocol = effectiveProtocol(model);
  return protocolLabels[protocol] ?? protocol;
}

const manualIds = computed(() => new Set(models.value.map(({ id }) => id)));
const discoveredIds = computed(() => new Set((props.discovered ?? []).map(({ id }) => id)));

const savedStarIds = computed(() => {
  const pid = props.providerId;
  if (!pid || !favorites.value) return new Set<ModelId>();
  const prefix = `${pid}/`;
  const result = new Set<ModelId>();
  for (const fav of favorites.value) {
    if (fav.provider === pid) {
      result.add(brand<ModelId>(fav.id.startsWith(prefix) ? fav.id.slice(prefix.length) : fav.id));
    }
  }
  return result;
});

function isStarred(modelId: ModelId): boolean {
  return props.providerId
    ? savedStarIds.value.has(modelId)
    : pendingStars.value.includes(modelId);
}

async function toggleStar(modelId: ModelId) {
  if (!props.providerId) {
    pendingStars.value = pendingStars.value.includes(modelId)
      ? pendingStars.value.filter((item) => item !== modelId)
      : [...pendingStars.value, modelId];
    return;
  }
  if (favorites.value === undefined || togglingStars.has(modelId)) return;
  const starred = !savedStarIds.value.has(modelId);
  togglingStars.add(modelId);
  try {
    await favoritesRpc.set({
      model: { provider: props.providerId, id: brand<ModelId>(`${props.providerId}/${modelId}`) },
      starred,
    });
  } catch {
    const label = displayedModels.value.find((item) => item.id === modelId)?.name || modelId;
    notifications.error(`Could not update the star for ${label}.`);
  } finally {
    togglingStars.delete(modelId);
  }
}

const displayedModels = computed(() => {
  if (!props.automatic) {
    return models.value;
  }
  const byId = new Map(models.value.map((model) => [model.id, model]));
  const merged: ConfiguredModel[] = [];
  for (const remote of props.discovered ?? []) {
    const override = byId.get(remote.id);
    merged.push(
      override
        ? { ...remote, ...override, protocolOverride: override.protocolOverride ?? remote.protocolOverride }
        : remote,
    );
  }
  const seen = new Set(merged.map((item) => item.id));
  for (const custom of models.value) {
    if (!seen.has(custom.id)) merged.push(custom);
  }
  return merged;
});

function matches(model: ConfiguredModel, query: string) {
  return `${model.name} ${model.id}`.toLowerCase().includes(query.trim().toLowerCase());
}

const visibleModels = computed(() =>
  displayedModels.value.filter((model) => matches(model, modelSearch.value)),
);

const manualDiscoverChoices = computed(() => {
  if (props.automatic || !props.discovered?.length) return [];
  return props.discovered.filter((model) => matches(model, modelSearch.value));
});

function toggleManualModel(model: ConfiguredModel) {
  if (manualIds.value.has(model.id)) {
    removeManualModel(model.id);
  } else {
    models.value = [...models.value, { ...model }];
  }
}

function selectAllDiscovered() {
  const next = new Map(models.value.map((item) => [item.id, item]));
  for (const item of manualDiscoverChoices.value) {
    if (!next.has(item.id)) next.set(item.id, { ...item });
  }
  models.value = [...next.values()];
}

function openQuickAdd() {
  quickAdding.value = true;
  quickAddId.value = "";
  quickAddError.value = "";
  void nextTick(() => quickAddInput.value?.focus());
}

function cancelQuickAdd() {
  quickAdding.value = false;
  quickAddId.value = "";
  quickAddError.value = "";
  void nextTick(() => addModelButton.value?.$el.focus());
}

function quickAddEscape(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  event.stopPropagation();
  cancelQuickAdd();
}

function rejectQuickAdd(message: string) {
  quickAddError.value = message;
  void nextTick(() => quickAddInput.value?.focus());
}

function commitQuickAdd(event?: KeyboardEvent) {
  if (event?.isComposing || event?.keyCode === 229) return;
  event?.preventDefault();
  const trimmed = quickAddId.value.trim();
  if (!trimmed) {
    rejectQuickAdd("Enter a model ID.");
    return;
  }
  if (displayedModels.value.some((item) => item.id === trimmed)) {
    rejectQuickAdd("Already in list.");
    return;
  }
  const created = ConfiguredModelSchema.safeParse({
    id: trimmed,
    name: "",
    contextWindow: 128_000,
    maxTokens: 16_384,
    reasoning: false,
    vision: false,
  });
  if (!created.success) {
    rejectQuickAdd(created.error.issues[0]?.message ?? "Invalid model ID.");
    return;
  }
  models.value = [...models.value, created.data];
  modelSearch.value = "";
  quickAdding.value = false;
  quickAddId.value = "";
  quickAddError.value = "";
  void nextTick(() => addModelButton.value?.$el.focus());
}

function removeManualModel(id: ModelId, event?: MouseEvent) {
  const button = event?.currentTarget;
  const controls = button instanceof HTMLElement
    ? Array.from(button.closest(".configured-models")?.querySelectorAll<HTMLButtonElement>(".model-remove") ?? [])
    : [];
  const index = controls.indexOf(button as HTMLButtonElement);
  const next = controls[index + 1] ?? controls[index - 1];
  const restoreFocus = button instanceof HTMLElement && document.activeElement === button;
  models.value = models.value.filter((model) => model.id !== id);
  pendingStars.value = pendingStars.value.filter((modelId) => modelId !== id);
  if (restoreFocus) {
    void nextTick(() => (next?.isConnected ? next : addModelButton.value?.$el)?.focus());
  }
}

const compactTokens = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 });
const exactTokens = new Intl.NumberFormat();
</script>

<template>
  <section class="provider-models" aria-label="Models">
    <header class="models-heading">
      <h3>
        Models
        <span>{{ modelSearch.trim() ? `${visibleModels.length} / ${displayedModels.length}` : displayedModels.length }}</span>
      </h3>
      <label
        v-if="modelSearch || displayedModels.length > 8 || (!automatic && (props.discovered?.length ?? 0) > 8)"
        class="models-filter"
      >
        <span class="i-codicon-search models-filter-icon" aria-hidden="true" />
        <input
          v-model="modelSearch"
          type="search"
          aria-label="Search models"
          placeholder="Filter models"
          @keydown.enter.prevent
        />
      </label>
      <div class="models-actions">
        <IconButton
          v-if="canDiscover !== false"
          :icon="loading ? 'i-codicon-loading' : 'i-codicon-refresh'"
          label="Refresh models"
          :title="loading ? 'Loading models…' : 'Refresh models'"
          :disabled="loading"
          @click="emit('fetch')"
        />
        <IconButton
          ref="addModelButton"
          icon="i-codicon-add"
          label="Add model"
          title="Add model"
          :disabled="quickAdding"
          @click="openQuickAdd"
        />
      </div>
    </header>

    <div v-if="quickAdding" class="quick-add-row">
      <input
        ref="quickAddInput"
        v-model="quickAddId"
        type="text"
        aria-label="Model ID"
        :aria-invalid="quickAddError ? true : undefined"
        :aria-describedby="quickAddError ? quickAddErrorId : undefined"
        placeholder="Model ID (e.g. gpt-5.4)"
        autocomplete="off"
        spellcheck="false"
        @input="quickAddError = ''"
        @keydown.enter="commitQuickAdd"
        @keydown.esc="quickAddEscape"
      />
      <Button variant="primary" :disabled="!quickAddId.trim()" @click="commitQuickAdd()">Add</Button>
      <Button @click="cancelQuickAdd">Cancel</Button>
    </div>
    <Notice v-if="quickAddError" :id="quickAddErrorId" severity="error">{{ quickAddError }}</Notice>
    <Notice v-if="props.error" severity="error">{{ props.error }}</Notice>
    <p v-if="loading" class="model-empty" role="status">Loading models…</p>

    <p
      v-if="!loading && !props.error && modelSearch.trim() && !visibleModels.length && !manualDiscoverChoices.length"
      class="model-empty"
      role="status"
    >
      No models match “{{ modelSearch.trim() }}”.
    </p>

    <template v-else-if="automatic">
      <ul v-if="visibleModels.length" class="configured-models">
        <li v-for="model in visibleModels" :key="model.id" class="model-row">
          <span class="model-copy">
            <span class="model-name" :title="model.name || model.id">{{ model.name || model.id }}</span>
            <span v-if="model.name && model.name !== model.id" class="model-id" :title="model.id">{{ model.id }}</span>
          </span>
          <span class="model-protocol-tag">{{ protocolLabel(model) }}</span>
          <span class="model-metrics" aria-hidden="true">
            <span
              class="model-context"
              :title="`Context window: ${exactTokens.format(model.contextWindow)} tokens`"
            >
              {{ compactTokens.format(model.contextWindow) }}
            </span>
            <span v-if="model.vision" class="model-capabilities">
              <span class="i-codicon-device-camera" title="Image input" />
            </span>
          </span>
          <IconButton
            v-if="!discoveredIds.has(model.id)"
            class="model-remove"
            icon="i-codicon-close"
            :label="`Remove ${model.name || model.id}`"
            title="Remove model"
            @click="removeManualModel(model.id, $event)"
          />
          <IconButton
            class="model-star"
            :icon="isStarred(model.id) ? 'i-codicon-star-full' : 'i-codicon-star-empty'"
            :label="
              isStarred(model.id)
                ? `Unstar ${model.name || model.id}`
                : `Star ${model.name || model.id}`
            "
            :title="isStarred(model.id) ? 'Unstar model' : 'Star model'"
            :aria-pressed="isStarred(model.id)"
            :disabled="!starsReady"
            :aria-disabled="togglingStars.has(model.id) || undefined"
            @click="toggleStar(model.id)"
          />
        </li>
      </ul>
      <p v-else-if="!loading && !props.error && !quickAdding" class="model-empty">
        No models loaded yet.
      </p>
    </template>

    <template v-else>
      <div v-if="manualDiscoverChoices.length" class="manual-catalog">
        <header>
          <span>Available ({{ modelSearch.trim() ? `${manualDiscoverChoices.length} / ${props.discovered?.length ?? 0}` : props.discovered?.length ?? 0 }})</span>
          <Button variant="text" @click="selectAllDiscovered">Select all</Button>
        </header>
        <ul class="catalog-choices">
          <li v-for="model in manualDiscoverChoices" :key="model.id">
            <label>
              <input
                type="checkbox"
                :checked="manualIds.has(model.id)"
                @change="toggleManualModel(model)"
              />
              <span class="model-copy">
                <span class="model-name" :title="model.name || model.id">{{ model.name || model.id }}</span>
                <span v-if="model.name && model.name !== model.id" class="model-id" :title="model.id">{{ model.id }}</span>
              </span>
              <span class="model-protocol-tag">{{ protocolLabel(model) }}</span>
            </label>
          </li>
        </ul>
      </div>

      <ul v-if="visibleModels.length" class="configured-models">
        <li v-for="model in visibleModels" :key="model.id" class="model-row">
          <span class="model-copy">
            <span class="model-name" :title="model.name || model.id">{{ model.name || model.id }}</span>
            <span v-if="model.name && model.name !== model.id" class="model-id" :title="model.id">{{ model.id }}</span>
          </span>
          <span class="model-protocol-tag">{{ protocolLabel(model) }}</span>
          <span class="model-metrics" aria-hidden="true">
            <span
              class="model-context"
              :title="`Context window: ${exactTokens.format(model.contextWindow)} tokens`"
            >
              {{ compactTokens.format(model.contextWindow) }}
            </span>
            <span v-if="model.vision" class="model-capabilities">
              <span class="i-codicon-device-camera" title="Image input" />
            </span>
          </span>
          <IconButton
            class="model-remove"
            icon="i-codicon-close"
            :label="`Remove ${model.name || model.id}`"
            title="Remove model"
            @click="removeManualModel(model.id, $event)"
          />
          <IconButton
            class="model-star"
            :icon="isStarred(model.id) ? 'i-codicon-star-full' : 'i-codicon-star-empty'"
            :label="
              isStarred(model.id)
                ? `Unstar ${model.name || model.id}`
                : `Star ${model.name || model.id}`
            "
            :title="isStarred(model.id) ? 'Unstar model' : 'Star model'"
            :aria-pressed="isStarred(model.id)"
            :disabled="!starsReady"
            :aria-disabled="togglingStars.has(model.id) || undefined"
            @click="toggleStar(model.id)"
          />
        </li>
      </ul>
      <p
        v-else-if="!loading && !manualDiscoverChoices.length && !props.error && !quickAdding"
        class="model-empty"
      >
        No models configured.
      </p>
    </template>
  </section>
</template>

<style scoped>
.provider-models {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.models-heading,
.models-actions,
.quick-add-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.models-heading,
.quick-add-row {
  flex: none;
}
.models-heading {
  gap: 8px;
}
.models-heading h3 {
  flex: none;
  margin: 0 auto 0 0;
  color: var(--strong);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.models-heading h3 span {
  margin-left: 5px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 400;
}
.models-filter {
  position: relative;
  display: flex;
  flex: 1 1 160px;
  align-items: center;
  min-width: 120px;
  max-width: 240px;
}
.models-filter-icon {
  position: absolute;
  left: 7px;
  color: var(--muted);
  font-size: 12px;
  pointer-events: none;
}
.models-filter input:not([type="checkbox"]) {
  height: 26px;
  min-height: 26px;
  padding: 2px 7px 2px 24px;
  font-size: 12px;
}
.models-actions {
  flex: none;
}
.models-actions button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
.quick-add-row input {
  flex: 1 1 200px;
}
.models-actions :deep(.i-codicon-loading) {
  animation: model-loading 850ms linear infinite;
}
@keyframes model-loading {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .models-actions :deep(.i-codicon-loading) {
    animation: none;
  }
}
.configured-models,
.catalog-choices {
  margin: 0;
  padding: 0;
  list-style: none;
}
.configured-models {
  flex: 1 1 auto;
  min-height: 120px;
  max-height: 260px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 4px;
}
:global(.settings-providers-only) .configured-models {
  max-height: none;
}
.configured-models li + li {
  border-top: 1px solid var(--border);
}
.model-row,
.catalog-choices label {
  display: flex;
  gap: 7px;
  align-items: center;
  width: 100%;
  min-width: 0;
  min-height: 29px;
  padding: 0 4px 0 8px;
  text-align: start;
  line-height: 18px;
}
.model-row:hover,
.catalog-choices label:hover {
  background: var(--hover);
}
.model-copy {
  display: flex;
  flex: 1;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}
.model-name,
.model-id {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-name {
  flex: 0 1 auto;
  color: var(--strong);
  font-weight: 500;
}
.model-id {
  flex: 0 2 auto;
  color: var(--muted);
  font-size: 11px;
}
.model-protocol-tag {
  flex: none;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--muted);
  font-size: 10px;
  line-height: 16px;
}
.model-metrics {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 5px;
  color: var(--muted);
}
.model-context {
  min-width: 4.5ch;
  text-align: end;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.model-capabilities {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1em;
  grid-template-rows: repeat(2, 1em);
  gap: 2px 3px;
  font-size: 11px;
}
.model-capabilities > * {
  width: 1em;
  height: 1em;
}
.model-capabilities:has(> :only-child) {
  grid-template-rows: 1em;
}
.model-star {
  flex: none;
  color: var(--muted);
}
.model-star[aria-pressed="true"],
.model-star[aria-pressed="true"]:hover:not(:disabled) {
  color: var(--accent);
}
.model-empty {
  margin: 0;
  padding: 10px 12px;
  color: var(--muted);
  font-size: 12px;
}
.provider-models > p.model-empty {
  border: 1px dashed var(--border);
  border-radius: 4px;
}
.manual-catalog {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 10px;
  background: var(--surface);
}
.manual-catalog > header {
  display: flex;
  flex: none;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: var(--muted);
}
.catalog-choices {
  flex: 1 1 auto;
  min-height: 100px;
  max-height: 200px;
  overflow: auto;
}
:global(.settings-providers-only) .catalog-choices {
  max-height: none;
}
.catalog-choices label {
  cursor: pointer;
}
input:not([type="checkbox"]) {
  width: 100%;
  min-width: 0;
  min-height: 28px;
  padding: 4px 7px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
  color: var(--fg);
}
@media (max-width: 580px) {
  .model-row {
    flex-wrap: wrap;
    padding-block: 6px;
  }
  .catalog-choices label {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    padding-block: 6px;
  }
  .catalog-choices .model-copy,
  .catalog-choices .model-protocol-tag {
    grid-column: 2;
  }
  .catalog-choices .model-protocol-tag {
    justify-self: start;
  }
  .model-copy {
    flex: 1 0 100%;
    flex-direction: column;
    align-items: stretch;
    gap: 0;
  }
  .model-name,
  .model-id {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>

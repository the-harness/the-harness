<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: QuickPick, TreeView, EditorTabs, ActionBar, Radio, InputBox. Adaptation: fixed model results with TreeView selection and inline star actions. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { IconButton } from "@harness/ui-components-base";
import { useOptionalService, useRootScope, useService } from "@harness/ui-di";
import { ModelFavoritesRpcContract, ModelFavoritesStateSyncContract, type ModelFavorite } from "@harness/model-favorites/contract";
import { RemoteHostProvidersContract } from "@harness/provider-manager/contract";
import { UiProviderManagerService } from "@harness/provider-manager/ui";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from "vue";
import { useRemoteHostRevision } from "./remoteHost.ts";
import {
  PopoverContent,
  PopoverPortal,
  PopoverRoot,
  PopoverTrigger,
  RadioGroupItem,
  RadioGroupRoot,
  TabsContent,
  TabsList,
  TabsRoot,
  TabsTrigger,
  TreeItem,
  TreeRoot,
} from "reka-ui";
import type {
  ChatModel,
  ChatModelCapability,
  ModelOptionValue,
} from "@harness/model-selection/types";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { SessionId } from "@harness/session-manager/types";
import { brand } from "@harness/brand";
import { PresetIcon } from "@harness/ui-components-base";

const props = defineProps<{
  models: readonly ChatModel[];
  modelValue: ModelId | "";
  options?: Readonly<Record<string, ModelOptionValue>>;
  sessionId?: SessionId;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: ModelId];
  "update:option": [key: string, value: ModelOptionValue | undefined];
  open: [];
  manage: [];
}>();
const allTab = "all";
const starredTab = "starred";
const compactTokens = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 });
const exactTokens = new Intl.NumberFormat();
const open = ref(false);
const search = ref("");
const activeTab = ref(allTab);
const rootScope = useRootScope();
const stateSync = rootScope.get(StateSyncClientService);
const favorites = stateSync.use(ModelFavoritesStateSyncContract).models;
const rpcClient = rootScope.get(RpcClientService);
const favoritesRpc = rpcClient.use(ModelFavoritesRpcContract);
const providerManager = useOptionalService(UiProviderManagerService);
const remoteHostRpc = rpcClient.use(RemoteHostProvidersContract);
const { revision: remoteHostRevision, ensure: ensureRemoteHostSync } = useRemoteHostRevision(stateSync);
const remoteHostNames = ref(new Map<ModelProviderId, string>());
const providerNames = computed(() => {
  const names = new Map<ModelProviderId, string>();
  for (const item of providerManager?.providers.value ?? []) {
    names.set(brand<ModelProviderId>(item.id), item.name);
  }
  for (const [id, label] of remoteHostNames.value) {
    names.set(id, label);
  }
  return names;
});
const notifications = useService(UiNotificationService);

let providerNamesRequest = 0;
async function refreshProviderNames() {
  const request = ++providerNamesRequest;
  try {
    const hostList = await remoteHostRpc.list().then(
      (items) => {
        ensureRemoteHostSync();
        return items;
      },
      () => [],
    );
    const names = new Map<ModelProviderId, string>();
    for (const item of hostList) {
      names.set(brand<ModelProviderId>(item.id), `${item.name} (${item.execution === "host" ? "Proxy" : "Host"})`);
    }
    if (request === providerNamesRequest) remoteHostNames.value = names;
  } catch {
    // Ignore when RemoteHostProvidersContract is unavailable in isolated fixtures.
  }
}
watch(() => remoteHostRevision.value, () => void refreshProviderNames(), {
  immediate: true,
});
const starredModels = computed(() => new Set(favorites.value?.map(modelKey)));
const pendingStars = reactive(new Set<string>());
const searchInput = useTemplateRef("searchInput");
const resultsList = useTemplateRef("resultsList");
const model = computed(() => props.models.find((item) => item.id === props.modelValue));
const hasThinking = computed(() => Boolean(model.value?.options?.length));
const providers = computed(() => [...new Set(props.models.map((item) => item.provider))]);
const providerTabs = computed(() => [
  { label: "All", value: allTab },
  { label: "Starred", value: starredTab },
  ...(providers.value.length > 1
    ? providers.value.map((provider) => ({
        label: providerLabel(provider),
        value: `provider:${provider}`,
      }))
    : []),
]);
const visibleModels = computed(() => {
  const query = search.value.trim().toLowerCase();
  return props.models.filter((item) => {
    if (!`${item.name} ${item.id} ${item.provider} ${providerLabel(item.provider)}`.toLowerCase().includes(query)) return false;
    if (activeTab.value === allTab) return true;
    if (activeTab.value === starredTab) return isStarred(item);
    return activeTab.value === `provider:${item.provider}`;
  });
});
const showProvider = computed(() =>
  providers.value.length > 1 && (activeTab.value === allTab || activeTab.value === starredTab),
);
const rows = computed(() => visibleModels.value.map((model) => {
  const provider = providerLabel(model.provider);
  const capabilities: readonly ChatModelCapability[] = model.capabilities ?? [];
  const context = model.contextWindow ? compactTokens.format(model.contextWindow) : undefined;
  const contextTitle = model.contextWindow
    ? `Context window: ${exactTokens.format(model.contextWindow)} tokens`
    : undefined;
  const output = model.maxTokens ? `Max output: ${exactTokens.format(model.maxTokens)} tokens` : undefined;
  const description = [provider, contextTitle, output, ...capabilities.map(({ label }) => label)]
    .filter(Boolean).join(" · ");
  const icons = capabilities.flatMap(({ id, label, icon }) => icon ? [{ id, label, icon }] : []);
  return { model, provider, icons, context, contextTitle, description };
}));
const emptyMessage = computed(() => {
  if (activeTab.value === starredTab && favorites.value === undefined) return "Loading starred models…";
  if (activeTab.value === starredTab && !search.value.trim()) return "No starred models yet.";
  return props.models.length ? "No models match your search." : "No models available.";
});
watch(providerTabs, (tabs) => {
  if (!tabs.some((tab) => tab.value === activeTab.value)) activeTab.value = allTab;
});
const optionGroups = computed(() =>
  (model.value?.options ?? []).map((opt) => {
    const values: ModelOptionValue[] = opt.values ? [...opt.values] : [false, true];
    const items = values.map((value) => ({ id: String(value), label: labelFor(value), value }));
    const current = props.options?.[opt.key] ?? opt.default;
    const selected = items.find((item) => item.value === current);
    return { opt, items, selected };
  }),
);
const selectedLevel = computed(
  () => optionGroups.value.find((group) => group.opt.key === "reasoning")?.selected,
);

function providerLabel(provider: ModelProviderId): string {
  return providerNames.value.get(provider) ?? (provider === "deepseek" ? "DeepSeek" : provider);
}

function labelFor(value: ModelOptionValue): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "number") return String(value);
  if (value === "xhigh") return "Extra high";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function modelKey(item: ModelFavorite): string {
  return JSON.stringify([item.provider, item.id]);
}

function isStarred(item: ChatModel): boolean {
  return starredModels.value.has(modelKey(item));
}

async function toggleStar(item: ChatModel, event: MouseEvent) {
  const key = modelKey(item);
  if (favorites.value === undefined || pendingStars.has(key)) return;
  const starred = !starredModels.value.has(key);
  const button = event.currentTarget;
  const restoreFocus = !starred && activeTab.value === starredTab && document.activeElement === button;
  pendingStars.add(key);
  try {
    await favoritesRpc.set({ model: { provider: item.provider, id: item.id }, starred });
    if (restoreFocus && open.value && activeTab.value === starredTab &&
        (document.activeElement === button || document.activeElement === document.body)) {
      searchInput.value?.focus({ preventScroll: true });
    }
  } catch {
    notifications.error(`Could not update the star for ${item.name}.`);
  } finally {
    pendingStars.delete(key);
  }
}

function selectModel(id: ModelId) {
  emit("update:modelValue", id);
  open.value = false;
}

function selectFirst(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || !visibleModels.value[0]) return;
  event.preventDefault();
  selectModel(visibleModels.value[0].id);
}

function openFromArrow(event: KeyboardEvent) {
  if (event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  open.value = true;
}

function focusModelList(event: KeyboardEvent) {
  if (event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  const list = resultsList.value;
  const row = list?.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]') ??
    list?.querySelector<HTMLElement>('[role="treeitem"]');
  if (!row) return;
  event.preventDefault();
  row.focus();
}

function focusStar(event: KeyboardEvent) {
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  const star = (event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(".model-picker-star:not(:disabled)");
  if (!star) return;
  event.preventDefault();
  star.focus();
}

function scrollProviderTabs(event: WheelEvent) {
  if (event.deltaX || !event.deltaY || event.shiftKey || event.ctrlKey) return;
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const strip = event.currentTarget;
  const previous = strip.scrollLeft;
  const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1;
  strip.scrollLeft += event.deltaY * step;
  if (strip.scrollLeft !== previous) event.preventDefault();
}

function focusSearch(event: Event) {
  if (!searchInput.value) return;
  event.preventDefault();
  searchInput.value.focus();
}

function manageProviders() {
  ownerChanged = true;
  open.value = false;
  emit("manage");
}

function selectOption(
  key: string,
  items: readonly { readonly id: string; readonly value: ModelOptionValue }[],
  id: unknown,
) {
  if (typeof id !== "string") return;
  emit("update:option", key, items.find((item) => item.id === id)?.value);
}

let ownerChanged = false;
watch(() => props.sessionId, () => {
  ownerChanged = open.value;
  open.value = false;
});
watch(open, (value) => {
  if (value) {
    ownerChanged = false;
    search.value = "";
    activeTab.value = allTab;
    emit("open");
  }
});
watch([open, activeTab, () => props.modelValue, () => props.models], ([visible]) => {
  const list = resultsList.value;
  const current = list?.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]');
  if (!visible || !list || !current) return;
  const viewport = list.getBoundingClientRect();
  const item = current.getBoundingClientRect();
  if (item.top < viewport.top) list.scrollTop -= viewport.top - item.top;
  else if (item.bottom > viewport.bottom) list.scrollTop += item.bottom - viewport.bottom;
}, { flush: "post" });

function closeAutoFocus(event: Event) {
  if (ownerChanged) event.preventDefault();
  ownerChanged = false;
}

function escapeKeyDown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) event.preventDefault();
}
</script>

<template>
  <PopoverRoot v-model:open="open" :modal="false">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="menu-trigger model-picker-trigger"
        aria-label="Select model"
        :title="selectedLevel ? `${model?.name} · Thinking: ${selectedLevel.label}` : model?.name ?? 'Select model'"
        @keydown.down="openFromArrow"
        @keydown.up="openFromArrow"
      >
        <span class="model-picker-name">{{ model?.name ?? "No model" }}</span>
        <span v-if="selectedLevel" class="model-picker-effort">
          <span class="model-picker-dot" aria-hidden="true">·</span>
          {{ selectedLevel.label }}
        </span>
        <span class="i-codicon-chevron-down model-picker-chevron" aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        class="popup-menu model-picker-popup"
        side="top"
        align="start"
        :side-offset="5"
        :collision-padding="8"
        @open-auto-focus="focusSearch"
        @close-auto-focus="closeAutoFocus"
        @escape-key-down="escapeKeyDown"
      >
        <TabsRoot v-model="activeTab" class="model-picker-tabs">
          <header class="model-picker-header">
            <div class="model-picker-search-row">
              <label class="model-picker-search">
                <span class="i-codicon-search" aria-hidden="true" />
                <input
                  ref="searchInput"
                  v-model="search"
                  type="search"
                  placeholder="Search models"
                  aria-label="Search models"
                  autocomplete="off"
                  @keydown.enter="selectFirst"
                  @keydown.down="focusModelList"
                />
              </label>
              <IconButton
                icon="i-codicon-settings-gear"
                label="Manage Model Providers"
                @click="manageProviders"
              />
            </div>
            <TabsList
              aria-label="Filter models"
              class="model-picker-provider-tabs"
              @wheel="scrollProviderTabs"
            >
              <TabsTrigger
                v-for="tab in providerTabs"
                :key="tab.value"
                :value="tab.value"
                class="model-picker-provider-tab"
              >
                {{ tab.label }}
              </TabsTrigger>
            </TabsList>
          </header>
          <TabsContent :key="activeTab" :value="activeTab" :tabindex="-1" class="model-picker-results">
            <div ref="resultsList" class="model-picker-list">
              <TreeRoot
                as="div"
                :items="visibleModels"
                :model-value="model"
                :get-key="(item) => item.id"
                class="model-picker-options"
                aria-label="Models"
              >
                <TreeItem
                  v-for="row in rows"
                  :key="modelKey(row.model)"
                  :value="row.model"
                  :level="1"
                  as="div"
                  class="model-picker-item"
                  :aria-label="row.model.name"
                  :aria-description="row.description"
                  :title="`${row.model.name} · ${row.description}`"
                  @select.prevent="selectModel(row.model.id)"
                  @keydown.tab.self="focusStar"
                >
                  <span class="model-picker-copy">
                    <span class="model-picker-item-name">{{ row.model.name }}</span>
                    <span v-if="showProvider" class="model-picker-provider">· {{ row.provider }}</span>
                  </span>
                  <span class="model-picker-metrics" aria-hidden="true">
                    <span v-if="row.context" class="model-picker-context" :title="row.contextTitle">{{ row.context }}</span>
                    <span v-if="row.icons.length" class="model-picker-capabilities">
                      <template v-for="capability in row.icons" :key="capability.id">
                        <span v-if="typeof capability.icon === 'string'" :class="capability.icon" :title="capability.label" />
                        <PresetIcon v-else :icon="capability.icon" :title="capability.label" />
                      </template>
                    </span>
                  </span>
                  <IconButton
                    class="model-picker-star"
                    tabindex="-1"
                    :icon="isStarred(row.model) ? 'i-codicon-star-full' : 'i-codicon-star-empty'"
                    :label="`Star ${row.model.name}`"
                    :title="isStarred(row.model) ? `Unstar ${row.model.name}` : `Star ${row.model.name}`"
                    :aria-pressed="isStarred(row.model)"
                    :disabled="favorites.value === undefined"
                    :aria-disabled="pendingStars.has(modelKey(row.model)) || undefined"
                    @mousedown.stop
                    @keydown.enter.space.stop
                    @click.stop="toggleStar(row.model, $event)"
                  />
                </TreeItem>
              </TreeRoot>
            </div>
            <p v-if="!visibleModels.length" class="model-picker-empty" role="status">
              {{ emptyMessage }}
              <button
                v-if="!props.models.length && activeTab !== starredTab"
                type="button"
                class="model-picker-configure-link"
                @click="manageProviders"
              >
                Configure
              </button>
            </p>
          </TabsContent>
        </TabsRoot>
        <div v-if="hasThinking" class="model-picker-thinking">
          <RadioGroupRoot
            v-for="group in optionGroups"
            :key="group.opt.key"
            :model-value="group.selected?.id"
            class="model-picker-levels"
            :aria-label="group.opt.label"
            orientation="horizontal"
            @update:model-value="selectOption(group.opt.key, group.items, $event)"
          >
            <RadioGroupItem v-for="item in group.items" :key="item.id" :value="item.id" class="model-picker-level">
              {{ item.label }}
            </RadioGroupItem>
          </RadioGroupRoot>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>

<style scoped>
.model-picker-trigger {
  min-width: 0;
}
.model-picker-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.model-picker-effort {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  flex-shrink: 0;
  color: var(--muted);
}
.model-picker-dot {
  opacity: 0.55;
}
.model-picker-chevron {
  flex-shrink: 0;
  color: var(--muted);
}
:global(.popup-menu.model-picker-popup) {
  display: flex;
  flex-direction: column;
  width: min(400px, calc(100vw - 16px));
  max-height: min(60vh, var(--reka-popover-content-available-height));
  padding: 4px;
}
.model-picker-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  padding: 4px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.model-picker-tabs {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  min-height: 0;
}
.model-picker-search-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.model-picker-search {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 27px;
  align-items: center;
  gap: 6px;
  padding-inline: 7px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
  color: var(--muted);
}
.model-picker-search:focus-within {
  border-color: var(--selection-border);
}
.model-picker-search input {
  width: 100%;
  min-width: 0;
  padding: 3px 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--fg);
}
.model-picker-provider-tabs {
  display: flex;
  gap: 2px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--vscode-scrollbarSlider-background, var(--border)) transparent;
}
.model-picker-provider-tab {
  flex: 0 0 auto;
  min-height: 27px;
  padding: 3px 8px;
  border-bottom: 2px solid transparent;
  color: var(--muted);
  white-space: nowrap;
  cursor: pointer;
}
.model-picker-provider-tab:hover {
  background: var(--hover);
  color: var(--fg);
}
.model-picker-provider-tab[data-state="active"] {
  border-bottom-color: var(--selection-border);
  color: var(--strong);
}
.model-picker-provider-tab:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -2px;
}
.model-picker-results {
  height: min(232px, 32vh);
  min-height: 0;
}
.model-picker-list {
  max-height: 100%;
  overflow-y: auto;
  scrollbar-gutter: stable;
}
.model-picker-star {
  flex-shrink: 0;
  color: var(--muted);
}
.model-picker-star[aria-pressed="true"] {
  color: var(--accent);
}
.model-picker-item {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 7px;
  min-width: 0;
  min-height: 29px;
  padding: 0 4px 0 8px;
  text-align: left;
  line-height: 18px;
  cursor: pointer;
  outline: none;
}
.model-picker-item:hover:not([aria-selected="true"]),
.model-picker-item:focus {
  background: var(--hover);
}
.model-picker-item[aria-selected="true"] {
  background: var(--selected);
}
.model-picker-options:focus-within .model-picker-item[aria-selected="true"] {
  background: var(--active-selection);
}
.model-picker-item:focus,
.model-picker-star:focus-visible,
.model-picker-level:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}
.model-picker-copy {
  display: flex;
  flex: 1;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}
.model-picker-item-name,
.model-picker-provider {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-picker-provider {
  max-width: 39%;
  color: var(--muted);
  font-size: 11px;
}
.model-picker-metrics {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 5px;
  color: var(--muted);
}
.model-picker-capabilities {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1em;
  grid-template-rows: repeat(2, 1em);
  gap: 2px 3px;
  font-size: 11px;
}
.model-picker-capabilities > * {
  width: 1em;
  height: 1em;
}
.model-picker-capabilities:has(> :only-child) {
  grid-template-rows: 1em;
}
.model-picker-context {
  min-width: 4.5ch;
  text-align: end;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 480px) {
  .model-picker-provider {
    display: none;
  }
}
@media (pointer: coarse) {
  .model-picker-item {
    min-height: 34px;
  }
}
.model-picker-thinking {
  margin-top: 4px;
  padding: 4px 8px 5px;
  flex-shrink: 0;
}
.model-picker-levels {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 4px;
}
.model-picker-level {
  flex: 1 0 auto;
  min-height: 24px;
  padding: 3px 7px;
  border: 1px solid transparent;
  border-radius: 3px;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}
.model-picker-level:hover {
  color: var(--fg);
  background: var(--hover);
}
.model-picker-level[data-state="checked"] {
  color: var(--fg);
  background: color-mix(in srgb, var(--fg) 10%, transparent);
  border-color: var(--vscode-contrastActiveBorder, transparent);
}
.model-picker-empty {
  margin: 7px 0 0;
  padding: 4px 8px 8px;
  color: var(--muted);
  font-size: 11px;
  line-height: 16px;
}
.model-picker-configure-link {
  margin-left: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--link, var(--accent));
  font: inherit;
  cursor: pointer;
}
.model-picker-configure-link:hover,
.model-picker-configure-link:focus-visible {
  text-decoration: underline;
}
@media (prefers-reduced-motion: reduce) {
  :global(.popup-menu.model-picker-popup[data-state="open"]) {
    animation: none;
  }
}
</style>

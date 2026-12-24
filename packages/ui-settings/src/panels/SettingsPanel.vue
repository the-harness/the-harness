<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; component: SettingsEditor. Adaptation: Search and category navigation for Harness preferences in the dialog and editor, stacking Harness target controls in narrow containers. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { IconButton } from "@harness/ui-components-base";
import { useScope, useService } from "@harness/ui-di";
import {
  UiSettingsService,
  type ResolvedSettingsSection,
  type SettingsCategory,
} from "../service.ts";
import ScopeProvider from "./ScopeProvider.vue";

const emit = defineEmits<{ reset: []; sidebarSide: [side: "left" | "right"]; openPanel: [id: string] }>();
defineProps<{ inDialog?: boolean }>();
const category = defineModel<SettingsCategory>("category", { default: "all" });
const search = defineModel<string>("search", { default: "" });

const panelScope = useScope();
const settings = useService(UiSettingsService);
const sections = settings.sections;
const activeSection = computed(() => sections.value.find((section) => section.id === category.value));
const harnessHost = computed(() => settings.harnessHost.value);
const harnesses = computed(() => harnessHost.value?.harnesses.value ?? []);
const targetHarnessId = computed({
  get: () =>
    settings.targetHarnessId.value ??
    harnessHost.value?.defaultHarnessId.value ??
    harnesses.value[0]?.harnessId,
  set: (id: string | undefined) => {
    settings.targetHarnessId.value = id;
  },
});
const selectedHarness = computed(() =>
  harnesses.value.find((item) => item.harnessId === targetHarnessId.value),
);
const targetScope = computed(() => {
  const target = selectedHarness.value;
  if (target && target.connected !== false) return harnessHost.value?.scope(target.harnessId);
});
const targetKey = computed(() => targetScope.value && Symbol(targetScope.value.id));
const showHarnessTarget = computed(
  () =>
    (harnesses.value.length > 1 || (harnesses.value.length > 0 && !selectedHarness.value)) &&
    (category.value === "all" || activeSection.value?.hasHarnessSettings),
);
const isFullPage = computed(
  () =>
    !query.value &&
    (activeSection.value?.display === "full" || activeSection.value?.display === "exclusive"),
);

const resultsId = useId();
const targetId = useId();
const root = ref<HTMLElement>();
const searchInput = ref<HTMLInputElement>();
const results = ref<HTMLElement>();
const settingsContent = ref<HTMLElement>();
const counts = ref<Record<string, number>>({});
const query = computed(() => search.value.trim().toLowerCase());
const total = computed(() => Object.values(counts.value).reduce((sum, count) => sum + count, 0));
const resultCount = computed(() =>
  category.value === "all" ? total.value : (counts.value[category.value] ?? 0),
);
let observer: MutationObserver | undefined;

function focusSearch() {
  searchInput.value?.focus();
}

function onPanelKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    focusSearch();
    searchInput.value?.select();
  }
}

function focusFirstResult(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const target = Array.from(settingsContent.value?.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), button:not(:disabled), select:not(:disabled), [tabindex="0"]',
  ) ?? []).find((element) => !element.closest("[hidden]") && element.checkVisibility());
  if (!target) return;
  event.preventDefault();
  target.focus();
}

function focus() {
  if (category.value === "providers" && root.value?.contains(document.activeElement)) return;
  focusSearch();
}

defineExpose({ focus, focusSearch });

function refreshMatches() {
  const terms = query.value.split(/\s+/).filter(Boolean);
  const next: Record<string, number> = {};
  for (const section of sections.value) {
    next[section.id] = 0;
    if (section.search === false) continue;
    const group = settingsContent.value?.querySelector(`[data-settings-category="${CSS.escape(section.id)}"]`);
    if (section.search === "section") {
      if (!terms.length) continue;
      const text = `${section.label} ${group?.textContent ?? ""}`.toLowerCase();
      if (terms.every((term) => text.includes(term))) next[section.id] = 1;
      continue;
    }
    for (const row of group?.querySelectorAll<HTMLElement>(".setting") ?? []) {
      const description = Array.from(row.querySelectorAll(":scope > :is(strong, span)"))
        .map((part) => part.textContent)
        .join(" ");
      const text = `${section.label} ${description}`.toLowerCase();
      const matches = terms.every((term) => text.includes(term));
      row.hidden = !matches;
      if (matches) next[section.id]!++;
    }
  }
  counts.value = next;
}

function chooseCategory(next: SettingsCategory) {
  category.value = next;
  results.value?.scrollTo({ top: 0 });
}

function onCategoryKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
  const buttons = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button"));
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  let next = index;
  if (event.key === "ArrowDown" || event.key === "ArrowRight") next = Math.min(buttons.length - 1, index + 1);
  else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = Math.max(0, index - 1);
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = buttons.length - 1;
  else return;
  event.preventDefault();
  event.stopPropagation();
  buttons[next]?.click();
  buttons[next]?.focus();
}

function showCategory(section: ResolvedSettingsSection) {
  if (section.display === "exclusive") return category.value === section.id;
  return (
    (category.value === "all" || category.value === section.id) &&
    (!query.value || (counts.value[section.id] ?? 0) > 0)
  );
}

function clearSearch() {
  search.value = "";
  chooseCategory("all");
  searchInput.value?.focus();
}

function openPanel(id: string) {
  emit("openPanel", id);
}

watch(query, refreshMatches);

watch(sections, (current) => {
  if (category.value !== "all" && !current.some((section) => section.id === category.value)) {
    chooseCategory("all");
  }
});

watch(category, async (next) => {
  if (next === "all" || !results.value) return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !results.value.contains(active)) return;
  await nextTick();
  if (active.closest("[hidden]")) {
    const target = settingsContent.value?.querySelector<HTMLElement>(
      `[data-settings-category="${CSS.escape(next)}"] :is(input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), [tabindex="0"])`,
    );
    target?.focus();
  }
});

onMounted(() => {
  if (!settingsContent.value) return;
  refreshMatches();
  observer = new MutationObserver(() => {
    if (query.value) refreshMatches();
  });
  observer.observe(settingsContent.value, { childList: true, subtree: true, characterData: true });
});

onBeforeUnmount(() => observer?.disconnect());
</script>
<template>
  <section ref="root" class="panel-fill settings-panel" :class="{ 'settings-in-dialog': inDialog }" @keydown="onPanelKeydown">
    <header class="settings-header">
      <h2 v-if="!inDialog">Settings</h2>
      <div class="settings-header-controls">
        <div class="settings-search" role="search">
          <span class="i-codicon-search" aria-hidden="true" />
          <input
            ref="searchInput"
            v-model="search"
            type="search"
            aria-label="Search settings"
            :aria-controls="resultsId"
            placeholder="Search settings"
            autocomplete="off"
            @input="chooseCategory('all')"
            @keydown.down="focusFirstResult"
          />
          <span v-if="query" class="settings-match-count" role="status">
            {{ resultCount }} {{ resultCount === 1 ? "setting" : "settings" }}
          </span>
          <IconButton
            v-if="search"
            icon="i-codicon-clear-all"
            label="Clear search"
            @click="clearSearch"
          />
        </div>
        <div v-if="showHarnessTarget" class="settings-harness-target">
          <label :for="targetId">Target</label>
          <select :id="targetId" v-model="targetHarnessId">
            <option v-if="!selectedHarness" :value="targetHarnessId" disabled>Select a Harness</option>
            <option v-for="item in harnesses" :key="item.harnessId" :value="item.harnessId">
              {{ item.name }}{{ item.location ? ` (${item.location})` : "" }}{{ item.connected === false ? " — offline" : "" }}
            </option>
          </select>
        </div>
      </div>
    </header>

    <div class="settings-body">
      <nav class="settings-categories" aria-label="Settings categories" @keydown="onCategoryKeydown">
        <button
          type="button"
          :aria-controls="resultsId"
          :aria-pressed="category === 'all'"
          @click="chooseCategory('all')"
        >
          <span class="settings-category-label">All settings</span>
        </button>
        <template v-for="item in sections" :key="item.id">
          <button
            v-if="!query || (counts[item.id] ?? 0) > 0"
            type="button"
            :aria-controls="resultsId"
            :aria-pressed="category === item.id"
            @click="chooseCategory(item.id)"
          >
            <span class="settings-category-label">{{ item.label }}</span>
            <span v-if="query" class="settings-category-count">({{ counts[item.id] ?? 0 }})</span>
          </button>
        </template>
      </nav>

      <div
        :id="resultsId"
        ref="results"
        class="settings-scroll"
        :class="{ 'settings-providers-only': isFullPage }"
        role="region"
        aria-label="Settings results"
      >
        <p v-if="query && !resultCount" class="settings-empty">
          No settings match “{{ search.trim() }}”.
        </p>
        <div ref="settingsContent" class="settings-content">
          <template v-for="section in sections" :key="section.id">
            <section
              v-if="section.display !== 'exclusive' || category === section.id"
              :hidden="!showCategory(section)"
              class="settings-section"
              :class="{ 'settings-section-providers': section.display !== 'inline' }"
              :data-settings-category="section.id"
            >
              <h3 v-if="section.display === 'inline'">{{ section.label }}</h3>
              <p v-if="section.hasHarnessSettings && harnessHost && !targetScope" class="settings-harness-offline">
                <template v-if="selectedHarness">
                  {{ selectedHarness.name }} is offline. Connect to it in Harnesses to configure these settings.
                </template>
                <template v-else>Select an available Harness to configure these settings.</template>
              </p>
              <template v-for="(item, index) in section.contributions" :key="index">
                <ScopeProvider
                  v-if="item.scope !== 'harness' || !harnessHost || targetScope"
                  :key="item.scope === 'harness' ? targetKey : undefined"
                  :scope="item.scope === 'harness' && targetScope ? targetScope : panelScope"
                >
                  <component
                    :is="item.component"
                    :openPanel="openPanel"
                    @reset="emit('reset')"
                    @sidebar-side="emit('sidebarSide', $event)"
                  />
                </ScopeProvider>
              </template>
            </section>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.settings-panel {
  container: settings / inline-size;
  --settings-gutter: clamp(10px, 4.2cqi, 24px);
  --settings-input-surface: color-mix(in srgb, var(--input), var(--fg) 6%);
  --settings-header-border: var(--vscode-settings-headerBorder, rgba(128, 128, 128, 0.35));
  --settings-sash-border: var(--vscode-settings-sashBorder, rgba(128, 128, 128, 0.35));
  --settings-header-fg: var(--vscode-settings-headerForeground, var(--strong));
  --settings-header-hover-fg: var(--vscode-settings-settingsHeaderHoverForeground, var(--strong));
}

.settings-in-dialog {
  flex: 1 1 auto;
  min-height: 0;
  height: auto;
}

.settings-header {
  flex: none;
  padding: 10px var(--settings-gutter) 12px;
  border-bottom: 1px solid var(--settings-header-border);
}

.settings-header > h2 {
  margin: 0 0 12px;
  color: var(--settings-header-fg);
  font-size: 18px;
  font-weight: 600;
  line-height: 1.25;
}

.settings-header-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.settings-search {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 2px 6px;
  border: 1px solid var(--vscode-settings-textInputBorder, var(--control-border));
  border-radius: 4px;
  background: var(--settings-input-surface);
  color: var(--muted);
}

.settings-search:focus-within {
  border-color: var(--selection-border);
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.settings-search input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--fg);
}

.settings-search input::-webkit-search-cancel-button {
  display: none;
}

.settings-match-count {
  flex: none;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.settings-harness-target {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted);
}

.settings-harness-target select {
  max-width: 220px;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--vscode-settings-textInputBorder, var(--control-border));
  border-radius: 4px;
  background: var(--settings-input-surface);
  color: var(--fg);
  font-size: 12px;
}

.settings-harness-offline {
  margin: 8px 10px;
  padding: 10px 12px;
  border: 1px dashed var(--border);
  border-radius: 6px;
  color: var(--muted);
  font-size: 12px;
}

.settings-body {
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  padding-block-start: 14px;
  padding-inline-start: var(--settings-gutter);
}

.settings-categories {
  display: flex;
  flex-direction: column;
  padding: 0 8px 10px 0;
  overflow: auto;
  border-inline-end: 1px solid var(--settings-sash-border);
}

.settings-categories button {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-start;
  height: 22px;
  line-height: 22px;
  padding: 0 8px;
  border-radius: 0;
  background: transparent;
  color: var(--fg);
  opacity: 0.9;
  text-align: start;
  font-weight: 400;
}

.settings-categories button:hover {
  background: transparent;
  color: var(--settings-header-hover-fg);
  opacity: 1;
}

.settings-categories button:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.settings-categories button[aria-pressed="true"] {
  background: transparent;
  color: var(--settings-header-fg);
  opacity: 1;
}

.settings-categories button[aria-pressed="true"] .settings-category-label {
  font-weight: 700;
}

.settings-category-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-category-count {
  flex: none;
  margin-left: 3px;
  opacity: 0.8;
  font-variant-numeric: tabular-nums;
}

.settings-scroll {
  min-width: 0;
  min-height: 0;
  overflow: auto;
}

.settings-content {
  padding: 0 var(--settings-gutter) 24px;
}

.settings-scroll.settings-providers-only > .settings-content {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding-bottom: 12px;
}

.settings-scroll.settings-providers-only .settings-section-providers:not([hidden]) {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
}

.settings-empty {
  margin: 0;
  padding: 18px var(--settings-gutter);
  color: var(--muted);
  overflow-wrap: anywhere;
}

.settings-section:not([hidden]) ~ .settings-section:not([hidden]) {
  margin-top: 12px;
}

.settings-section > h3 {
  margin: 0 0 3px;
  padding-inline: 12px;
  color: var(--settings-header-fg);
  font-size: 17px;
  line-height: 24px;
  font-weight: 600;
}

.settings-panel :deep(.setting) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: 2px;
  padding: 8px 12px 10px;
  border-radius: 4px;
  line-height: 1.4;
}

.settings-panel :deep(.setting[hidden]) {
  display: none;
}

.settings-panel :deep(.setting:hover),
.settings-panel :deep(.setting:has(> :focus-visible, > [data-state="open"])) {
  background: var(--vscode-settings-rowHoverBackground, color-mix(in srgb, var(--hover) 40%, transparent));
}

.settings-panel :deep(.setting > strong) {
  color: var(--settings-header-fg);
  font-size: 13px;
  font-weight: 600;
  user-select: text;
  -webkit-user-select: text;
}

.settings-panel :deep(.setting > span) {
  color: var(--fg);
  opacity: 0.9;
  font-size: 13px;
  user-select: text;
  -webkit-user-select: text;
}

.settings-panel :deep(.setting > :is(button, select)) {
  justify-self: start;
  width: min(100%, 320px);
  min-width: 0;
  margin-top: 9px;
}

.settings-panel :deep(.setting > .select-box:not(:disabled)) {
  background: var(--settings-input-surface);
}

.settings-panel :deep(.setting > .select-box) {
  height: 26px;
  padding-block: 0;
}

.settings-panel :deep(.setting > .secondary-button) {
  width: fit-content;
  max-width: 100%;
  min-height: 26px;
  padding: 3px 9px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
  line-height: 1.4;
}

.settings-panel :deep(.setting > .secondary-button:hover) {
  background: var(--hover);
  color: var(--strong);
}

@container settings (width < 580px) {
  .settings-header-controls {
    flex-direction: column;
    align-items: stretch;
  }

  .settings-search {
    flex: none;
  }

  .settings-harness-target {
    min-width: 0;
  }

  .settings-harness-target select {
    flex: 1;
    min-width: 0;
    max-width: none;
  }

  .settings-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    padding: 0;
  }

  .settings-categories {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 2px;
    padding: 6px var(--settings-gutter);
    border-inline-end: 0;
    border-bottom: 1px solid var(--settings-header-border);
    max-height: 25vh;
  }

  .settings-categories button {
    height: 26px;
    white-space: nowrap;
  }

  .settings-content {
    padding-top: 12px;
  }
}
</style>

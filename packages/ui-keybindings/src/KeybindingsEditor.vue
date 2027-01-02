<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: KeybindingsEditor, DefineKeybindingWidget. Adaptation: Keyboard Shortcuts editor with assembly-owned definitions and scoped dispatch suspension for focused key recorders. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef, watch } from "vue";
import { Button, ContextMenu, IconButton, Menu, MenuAction } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { filterAndSortKeybindings } from "./filter.ts";
import { canonicalizeKeybinding, formatKeybindingParts, keybindingFromEvent } from "./keys.ts";
import { UiKeybindingsService, type ResolvedKeybinding } from "./service.ts";
import type { KeybindingsEditorShortcuts } from "./editorShortcuts.ts";

const props = defineProps<{ shortcuts: KeybindingsEditorShortcuts }>();

const keybindings = useService(UiKeybindingsService);

const searchQuery = ref("");
const recordingSearch = ref(false);
const searchRecorded = ref<string[]>([]);
const sortByPrecedence = ref(false);
const selectedId = ref<string>();
const rowIdPrefix = useId();

const searchInputRef = useTemplateRef<HTMLInputElement>("searchInput");
const gridRef = useTemplateRef<HTMLElement>("grid");
const tableRef = useTemplateRef<HTMLElement>("tableBody");
const contextMenuRef = useTemplateRef<{ show: (anchor: MouseEvent | HTMLElement, returnFocus?: HTMLElement) => void }>("contextMenu");
const contextTarget = ref<ResolvedKeybinding>();

const definingEntry = ref<ResolvedKeybinding>();
const defineRecorded = ref<string[]>([]);
const defineInputRef = useTemplateRef<HTMLInputElement>("defineInput");

keybindings.useSuspension(defineInputRef);
keybindings.useSuspension(() => recordingSearch.value ? searchInputRef.value : undefined);

const filteredBindings = computed(() =>
  filterAndSortKeybindings(keybindings.bindings.value, searchQuery.value, sortByPrecedence.value),
);

const hasCustomized = computed(() => keybindings.bindings.value.some((item) => item.isCustomized));

const selectedIndex = computed(() => {
  if (!selectedId.value) return -1;
  return filteredBindings.value.findIndex((item) => item.id === selectedId.value);
});

const selectedEntry = computed(() =>
  selectedIndex.value >= 0 ? filteredBindings.value[selectedIndex.value] : undefined,
);

const definePreviewChords = computed(() =>
  defineRecorded.value.map((spec) => formatKeybindingParts(spec)[0] ?? []),
);

const defineSpec = computed(() => defineRecorded.value.join(" "));

const defineExistingCount = computed(() => {
  if (!defineSpec.value || !definingEntry.value) return 0;
  const targetCanonical = canonicalizeKeybinding(defineSpec.value);
  return keybindings.bindings.value.filter(
    (item) =>
      item.id !== definingEntry.value!.id &&
      item.key &&
      canonicalizeKeybinding(item.key) === targetCanonical,
  ).length;
});

watch(filteredBindings, (list) => {
  if (!list.length) {
    selectedId.value = undefined;
    return;
  }
  if (!selectedId.value || !list.some((item) => item.id === selectedId.value)) {
    selectedId.value = list[0]!.id;
  }
});

function focusSearch() {
  searchInputRef.value?.focus();
}

function focusTable() {
  gridRef.value?.focus();
}

function findKeybindings() {
  focusSearch();
  searchInputRef.value?.select();
}

defineExpose({ focus: focusSearch, focusSearch });

function toggleRecordSearch() {
  recordingSearch.value = !recordingSearch.value;
  searchRecorded.value = [];
  focusSearch();
}

function clearSearch() {
  searchQuery.value = "";
  searchRecorded.value = [];
  focusSearch();
}

async function resetAll() {
  keybindings.resetAll();
  await nextTick();
  focusSearch();
}

function onSearchKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (recordingSearch.value) {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      recordingSearch.value = false;
      searchRecorded.value = [];
      return;
    }
    const spec = keybindingFromEvent(event);
    if (!spec) return;
    if (searchRecorded.value.length >= 2) {
      searchRecorded.value = [spec];
    } else {
      searchRecorded.value = [...searchRecorded.value, spec];
    }
    searchQuery.value = JSON.stringify(searchRecorded.value.join(" "));
    return;
  }
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    searchInputRef.value?.select();
    return;
  }
  if (event.key === "ArrowDown" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    if (!selectedId.value && filteredBindings.value.length) {
      selectedId.value = filteredBindings.value[0]!.id;
    }
    focusTable();
  }
}

function scrollRowIntoView(id: string) {
  nextTick(() => {
    const row = tableRef.value?.querySelector<HTMLElement>(`[data-keybinding-id="${CSS.escape(id)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  });
}

function moveSelection(delta: number) {
  const list = filteredBindings.value;
  if (!list.length) return;
  const current = selectedIndex.value >= 0 ? selectedIndex.value : (delta > 0 ? -1 : 0);
  const next = Math.max(0, Math.min(list.length - 1, current + delta));
  const item = list[next]!;
  selectedId.value = item.id;
  focusTable();
  scrollRowIntoView(item.id);
}

function movePage(direction: number) {
  const table = tableRef.value;
  const row = table?.querySelector<HTMLElement>(".keybinding-row");
  if (!table || !row) return;
  const pageSize = Math.max(1, Math.floor(table.clientHeight / row.getBoundingClientRect().height) - 1);
  moveSelection(direction * pageSize);
}

function selectRow(item: ResolvedKeybinding) {
  selectedId.value = item.id;
}

async function openDefineModal(item: ResolvedKeybinding) {
  selectRow(item);
  definingEntry.value = item;
  defineRecorded.value = [];
  await nextTick();
  defineInputRef.value?.focus();
}

function closeDefineModal(restoreTableFocus = true) {
  definingEntry.value = undefined;
  defineRecorded.value = [];
  if (restoreTableFocus) {
    nextTick(() => focusTable());
  }
}

function onDefineFocusOut(event: FocusEvent) {
  if (!(event.relatedTarget instanceof Node) || !(event.currentTarget as HTMLElement).contains(event.relatedTarget)) {
    closeDefineModal(false);
  }
}

function commitDefineModal() {
  const entry = definingEntry.value;
  if (!entry || !defineSpec.value) return;
  keybindings.rebind(entry.id, defineSpec.value);
  closeDefineModal(true);
}

function onDefineKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;
  if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    if (defineRecorded.value.length) {
      commitDefineModal();
    } else {
      closeDefineModal(true);
    }
    return;
  }
  if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    if (defineRecorded.value.length) {
      defineRecorded.value = [];
    } else {
      closeDefineModal(true);
    }
    return;
  }
  const spec = keybindingFromEvent(event);
  if (!spec) return;
  if (defineRecorded.value.length >= 2) {
    defineRecorded.value = [spec];
  } else {
    defineRecorded.value = [...defineRecorded.value, spec];
  }
}

function showExistingConflicts() {
  if (!defineSpec.value) return;
  searchQuery.value = JSON.stringify(defineSpec.value);
  closeDefineModal(false);
  focusSearch();
}

function showSameKeybindings(item: ResolvedKeybinding) {
  if (!item.key) return;
  searchQuery.value = JSON.stringify(item.key);
  focusSearch();
}

function removeKeybinding(item: ResolvedKeybinding) {
  selectRow(item);
  if (item.key) {
    keybindings.disable(item.id);
  }
  focusTable();
}

function resetKeybinding(item: ResolvedKeybinding) {
  selectRow(item);
  keybindings.reset(item.id);
  focusTable();
}

function onTableKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    findKeybindings();
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveSelection(1);
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    moveSelection(-1);
    return;
  }
  if (event.key === "Home") {
    event.preventDefault();
    if (filteredBindings.value.length) {
      selectedId.value = filteredBindings.value[0]!.id;
      focusTable();
      scrollRowIntoView(selectedId.value);
    }
    return;
  }
  if (event.key === "End") {
    event.preventDefault();
    if (filteredBindings.value.length) {
      selectedId.value = filteredBindings.value[filteredBindings.value.length - 1]!.id;
      focusTable();
      scrollRowIntoView(selectedId.value);
    }
    return;
  }
  if (event.key === "PageDown") {
    event.preventDefault();
    movePage(1);
    return;
  }
  if (event.key === "PageUp") {
    event.preventDefault();
    movePage(-1);
    return;
  }
  const current = selectedEntry.value;
  if (!current) return;
  if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
    event.preventDefault();
    const row = tableRef.value?.querySelector<HTMLElement>(
      `[data-keybinding-id="${CSS.escape(current.id)}"]`,
    );
    if (row) {
      contextTarget.value = current;
      void nextTick().then(() => {
        contextMenuRef.value?.show(row, gridRef.value ?? undefined);
      });
    }
  }
}

async function openRowContextMenu(item: ResolvedKeybinding, event: MouseEvent) {
  selectRow(item);
  contextTarget.value = item;
  await nextTick();
  contextMenuRef.value?.show(event, gridRef.value ?? undefined);
}

props.shortcuts.change.use({
  target: gridRef,
  when: () => !definingEntry.value && !!selectedEntry.value,
  run: (event) => {
    if (event.keyCode === 229 || event.target !== gridRef.value) return false;
    if (selectedEntry.value) void openDefineModal(selectedEntry.value);
  },
});
function removeSelectedKeybinding(event: KeyboardEvent) {
  if (event.keyCode === 229 || event.target !== gridRef.value) return false;
  if (selectedEntry.value) removeKeybinding(selectedEntry.value);
}
props.shortcuts.remove.use({
  target: gridRef,
  when: () => !definingEntry.value && !!selectedEntry.value?.key,
  run: removeSelectedKeybinding,
});
keybindings.use({
  key: "Backspace",
  target: gridRef,
  when: () => !props.shortcuts.remove.isCustomized.value && !definingEntry.value && !!selectedEntry.value?.key,
  run: removeSelectedKeybinding,
});

const rowMenu = new Menu<ResolvedKeybinding>({
  copy: (entry) => [
    MenuAction.create({
      id: "copy",
      label: "Copy",
      run: () =>
        void navigator.clipboard?.writeText(
          JSON.stringify({ key: entry.key, command: entry.id }, null, "  "),
        ),
    }),
    MenuAction.create({
      id: "copy-command",
      label: "Copy Command ID",
      run: () => void navigator.clipboard?.writeText(entry.id),
    }),
    MenuAction.create({
      id: "copy-title",
      label: "Copy Command Title",
      run: () =>
        void navigator.clipboard?.writeText(
          entry.category ? `${entry.category}: ${entry.label}` : entry.label,
        ),
    }),
  ],
  edit: (entry) => [
    MenuAction.create({
      id: "change",
      label: entry.key ? "Change Keybinding…" : "Add Keybinding…",
      shortcut: props.shortcuts.change,
      run: () => void openDefineModal(entry),
    }),
  ],
  state: (entry) => [
    MenuAction.create({
      id: "remove",
      label: "Remove Keybinding",
      shortcut: props.shortcuts.remove,
      disabled: !entry.key,
      run: () => removeKeybinding(entry),
    }),
    MenuAction.create({
      id: "reset",
      label: "Reset Keybinding",
      disabled: !entry.isCustomized,
      run: () => resetKeybinding(entry),
    }),
  ],
  similar: (entry) => [
    MenuAction.create({
      id: "show-same",
      label: "Show Same Keybindings",
      disabled: !entry.key,
      run: () => showSameKeybindings(entry),
    }),
  ],
});

const contextMenuGroups = computed(() =>
  contextTarget.value ? rowMenu.resolve(contextTarget.value) : [],
);

function onEditorKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    findKeybindings();
  }
}
</script>

<template>
  <div class="keybindings-editor" @keydown="onEditorKeydown">
    <div class="keybindings-header">
      <div class="search-container">
        <input
          ref="searchInput"
          v-model="searchQuery"
          type="search"
          class="keybindings-search-input"
          :class="{ recording: recordingSearch }"
          :placeholder="
            recordingSearch
              ? 'Recording Keys. Press Escape to exit'
              : 'Type to search in keybindings'
          "
          aria-label="Search keybindings"
          @keydown="onSearchKeydown"
        />
        <div class="keybindings-search-actions-container">
          <span v-if="recordingSearch" class="recording-badge">Recording Keys</span>
          <IconButton
            icon="i-codicon-record-keys"
            label="Record Keys"
            title="Record Keys"
            :aria-pressed="recordingSearch"
            :class="{ active: recordingSearch }"
            @click="toggleRecordSearch"
          />
          <IconButton
            icon="i-codicon-arrow-swap"
            label="Sort by Precedence"
            title="Sort by Precedence (Highest first)"
            :aria-pressed="sortByPrecedence"
            :class="{ active: sortByPrecedence }"
            @click="sortByPrecedence = !sortByPrecedence"
          />
          <IconButton
            icon="i-codicon-clear-all"
            label="Clear Keybindings Search Input"
            title="Clear Keybindings Search Input"
            :disabled="!searchQuery"
            @click="clearSearch"
          />
          <Button v-if="hasCustomized" variant="secondary" @click="resetAll">
            Reset all
          </Button>
        </div>
      </div>
    </div>

    <div
      ref="grid"
      class="keybindings-body"
      role="grid"
      tabindex="0"
      aria-label="Keyboard Shortcuts"
      :aria-activedescendant="selectedEntry ? `${rowIdPrefix}-${selectedEntry.id}` : undefined"
      @keydown="onTableKeydown"
    >
      <div class="keybindings-table-header" role="row">
        <div class="col-actions" role="columnheader" aria-label="Actions" />
        <div class="col-command" role="columnheader">Command</div>
        <div class="col-keybinding" role="columnheader">Keybinding</div>
        <div class="col-source" role="columnheader">Source</div>
      </div>

      <div
        ref="tableBody"
        class="keybindings-table-body"
        role="rowgroup"
      >
        <div v-if="!filteredBindings.length" class="keybindings-empty">
          No matching keybindings found
        </div>
        <div
          v-for="item in filteredBindings"
          :key="item.id"
          class="keybinding-row"
          :class="{ selected: selectedId === item.id }"
          :data-keybinding-id="item.id"
          :id="`${rowIdPrefix}-${item.id}`"
          role="row"
          :aria-selected="selectedId === item.id"
          @click="selectRow(item)"
          @dblclick="openDefineModal(item)"
          @contextmenu.prevent="openRowContextMenu(item, $event)"
        >
          <div class="col-actions" role="gridcell">
            <div class="row-actions">
              <IconButton
                icon="i-codicon-edit"
                :label="`Change Keybinding for ${item.label}`"
                title="Change Keybinding"
                @click.stop="openDefineModal(item)"
              />
            </div>
          </div>

          <div class="col-command" role="gridcell" :title="`${item.category ? item.category + ': ' : ''}${item.label} (${item.id})`">
            <span class="command-title">
              <span v-if="item.category" class="command-category">{{ item.category }}: </span>
              <span>{{ item.label }}</span>
            </span>
            <span class="command-id">{{ item.id }}</span>
          </div>

          <div class="col-keybinding" role="gridcell">
            <div v-if="item.key" class="monaco-keybinding">
              <template v-for="(chord, ci) in formatKeybindingParts(item.key)" :key="ci">
                <span v-if="ci > 0" class="monaco-keybinding-chord-sep" aria-hidden="true" />
                <kbd v-for="(token, ti) in chord" :key="ti" class="monaco-keybinding-key">
                  {{ token }}
                </kbd>
              </template>
              <button
                v-if="item.conflicts.length"
                type="button"
                class="conflict-badge"
                :title="`${item.conflicts.length} conflict(s): ${item.conflicts.join(', ')}`"
                :aria-label="`Show ${item.conflicts.length} conflicting ${item.conflicts.length === 1 ? 'keybinding' : 'keybindings'} for ${item.label}`"
                @click.stop="showSameKeybindings(item)"
              >
                {{ item.conflicts.length }}
              </button>
            </div>
            <span v-else class="unbound-label">—</span>
          </div>

          <div class="col-source" role="gridcell">
            <span class="source-label" :class="{ user: item.isCustomized }">
              {{ item.isCustomized ? "User" : "System" }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <div
      v-if="definingEntry"
      class="define-keybinding-backdrop"
      @mousedown.self="closeDefineModal(true)"
    >
      <div
        class="define-keybinding-widget"
        role="dialog"
        aria-modal="true"
        :aria-label="`Define keybinding for ${definingEntry.label}`"
        @focusout="onDefineFocusOut"
        @keydown.escape.stop.prevent="closeDefineModal(true)"
      >
        <div class="define-message">
          Press desired key combination and then press ENTER.
        </div>
        <input
          ref="defineInput"
          type="text"
          readonly
          class="define-input"
          :value="defineSpec"
          aria-label="Key combination"
          @keydown="onDefineKeydown"
        />
        <div class="define-output">
          <template v-for="(chord, ci) in definePreviewChords" :key="ci">
            <span v-if="ci > 0" class="chord-to">chord to</span>
            <span class="monaco-keybinding">
              <kbd v-for="(token, ti) in chord" :key="ti" class="monaco-keybinding-key">
                {{ token }}
              </kbd>
            </span>
          </template>
        </div>
        <div v-if="defineExistingCount > 0" class="define-existing">
          <button type="button" class="existing-link" @click="showExistingConflicts">
            {{
              defineExistingCount === 1
                ? "1 existing command has this keybinding"
                : `${defineExistingCount} existing commands have this keybinding`
            }}
          </button>
        </div>
      </div>
    </div>

    <ContextMenu ref="contextMenu" label="Keybinding actions" :groups="contextMenuGroups" />
  </div>
</template>

<style scoped>
.keybindings-editor {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  container: keybindings / inline-size;
  padding: 12px 16px 0;
  color: var(--fg);
  user-select: none;
}

.keybindings-header {
  flex: none;
  padding-bottom: 10px;
}

.search-container {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
}

.keybindings-search-input {
  flex: 1 1 0;
  min-width: 0;
  height: 28px;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid var(--vscode-settings-textInputBorder, var(--border));
  background: var(--input, var(--surface));
  color: var(--fg);
  font-size: 12.5px;
}

.keybindings-search-input:focus {
  outline: 1px solid var(--accent);
  border-color: var(--accent);
}

.keybindings-search-input::-webkit-search-cancel-button {
  display: none;
}

.keybindings-search-input.recording {
  border-color: var(--accent);
}

.keybindings-search-actions-container {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
}

.keybindings-search-actions-container :deep(.active) {
  background: var(--active-selection, rgba(128, 128, 128, 0.22));
  color: var(--fg);
}

.recording-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 3px;
  background: var(--vscode-badge-background, var(--button));
  color: var(--vscode-badge-foreground, var(--button-fg, white));
}

.keybindings-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border);
  overflow-x: auto;
}

.keybindings-table-header {
  min-width: 640px;
  flex: none;
  display: flex;
  align-items: center;
  height: 30px;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  border-bottom: 1px solid var(--border);
}

.keybindings-table-body {
  min-width: 640px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  outline: none;
}

.keybinding-row {
  display: flex;
  align-items: center;
  min-height: 28px;
  font-size: 12.5px;
  border-bottom: 1px solid transparent;
  cursor: default;
}

.keybinding-row:nth-child(even) {
  background: rgba(128, 128, 128, 0.04);
}

.keybinding-row:hover {
  background: var(--hover);
}

.keybinding-row.selected {
  background: var(--active-selection, rgba(59, 130, 246, 0.16));
}

.keybindings-body:focus .keybinding-row.selected {
  outline: 1px solid var(--accent);
  outline-offset: -1px;
}

.col-actions {
  width: 40px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
}

.row-actions {
  opacity: 0;
  display: flex;
  align-items: center;
}

.keybinding-row:hover .row-actions,
.row-actions:focus-within,
.keybinding-row.selected .row-actions {
  opacity: 1;
}

.col-command {
  width: 48%;
  padding-right: 10px;
  display: flex;
  align-items: baseline;
  gap: 8px;
  overflow: hidden;
  white-space: nowrap;
}

.command-title {
  overflow: hidden;
  text-overflow: ellipsis;
}

.command-category {
  color: var(--muted);
}

.command-id {
  font-size: 11px;
  color: var(--subtle);
  font-family: var(--font-mono, monospace);
  overflow: hidden;
  text-overflow: ellipsis;
}

.col-keybinding {
  width: 28%;
  padding-right: 10px;
  display: flex;
  align-items: center;
  overflow: hidden;
}

.col-source {
  flex: 1 1 0;
  min-width: 72px;
}

.monaco-keybinding {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.monaco-keybinding-key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 3px;
  border: 1px solid var(--border);
  border-bottom-width: 2px;
  background: var(--surface);
  color: var(--fg);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  line-height: 1;
}

.monaco-keybinding-chord-sep {
  width: 6px;
}

.conflict-badge {
  margin-left: 6px;
  padding: 0 5px;
  height: 16px;
  border: none;
  border-radius: 999px;
  background: rgba(217, 119, 6, 0.22);
  color: #f59e0b;
  font-size: 10px;
  cursor: pointer;
}

.unbound-label {
  color: var(--subtle);
  font-size: 12px;
}

.source-label {
  font-size: 12px;
  color: var(--muted);
}

.source-label.user {
  color: var(--accent);
  font-weight: 500;
}

.keybindings-empty {
  padding: 24px 0;
  text-align: center;
  color: var(--subtle);
  font-size: 12.5px;
}

.define-keybinding-backdrop {
  position: absolute;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.25);
}

.define-keybinding-widget {
  width: 400px;
  min-width: 0;
  max-height: 100%;
  overflow: auto;
  padding: 14px 16px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--raised, var(--surface));
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.define-message {
  flex-shrink: 0;
  font-size: 12.5px;
  color: var(--fg);
  text-align: center;
}

.define-input {
  width: 100%;
  height: 28px;
  flex-shrink: 0;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--accent);
  background: var(--input, var(--surface));
  color: var(--fg);
  text-align: center;
  font-family: var(--font-mono, monospace);
  font-size: 12px;
}

.define-output {
  min-height: 22px;
  max-width: 100%;
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.define-output .monaco-keybinding {
  max-width: 100%;
  flex-wrap: wrap;
  justify-content: center;
}

.chord-to {
  font-size: 11.5px;
  color: var(--muted);
}

.define-existing {
  flex-shrink: 0;
  font-size: 12px;
}

.existing-link {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--accent);
  text-decoration: underline;
  cursor: pointer;
  font-size: 12px;
}
@container keybindings (width < 500px) {
  .search-container {
    flex-wrap: wrap;
    gap: 6px;
  }

  .keybindings-search-input {
    flex: none;
    width: 100%;
    min-width: 0;
    padding-right: 8px;
  }

  .keybindings-search-actions-container {
    position: static;
    flex-wrap: wrap;
  }
}
</style>

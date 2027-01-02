<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: List, InputBox, ActionBar, Button, IconButton
  Adaptation: Global Prompt Stash secondary sidebar view with filter InputBox, inline create/edit editor, hover ActionBar, keyboard navigation, and active-composer insertion.
-->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { UiComposerService } from "@harness/chat-composer/ui";
import { useImageSrc } from "@harness/chat-transcript/ui";
import { extractText, ImageBlock } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { Button, IconButton, SearchInput } from "@harness/ui-components-base";
import { useOptionalService, useRootScope, useService } from "@harness/ui-di";
import { formatKeybinding } from "@harness/ui-keybindings";
import { UiTabsService } from "@harness/ui-tabs";
import { ViewVisibility } from "@harness/ui-components-view";
import { mergeStashIntoDraft, UiPromptStashService, type PromptStashEntry } from "../index.ts";
import { PromptStashUiBridge } from "./bridge.ts";

const stash = useService(UiPromptStashService);
const bridge = useOptionalService(PromptStashUiBridge);
const sessions = useOptionalService(UiSessionManagerService);
const chatManager = useOptionalService(UiChatManagerService);
const tabs = useOptionalService(UiTabsService);
const panelVisible = inject(
  ViewVisibility,
  computed(() => true),
);

const unavailableImages = reactive(new Set<string>());
const hasImageRpc = Boolean(useRootScope().getOptional(RpcClientService));
const imageSrc = hasImageRpc ? useImageSrc(unavailableImages) : () => undefined;

function primarySessionIdOf(tabsService: UiTabsService | undefined): SessionId | undefined {
  const descriptor = tabsService?.get("primary")?.descriptor;
  if (descriptor && "sessionId" in descriptor && typeof descriptor.sessionId === "string") {
    return descriptor.sessionId as SessionId;
  }
  return undefined;
}

const activeSessionId = computed<SessionId | undefined>(() => {
  return primarySessionIdOf(tabs) ?? sessions?.activeId.value;
});
watch(
  activeSessionId,
  (id, _previous, onCleanup) => {
    if (id && chatManager) onCleanup(chatManager.retain(id));
  },
  { immediate: true },
);

const activeComposer = computed(() => {
  const id = activeSessionId.value;
  if (!id || !chatManager) return undefined;
  return chatManager.scope(id).getOptional(UiComposerService);
});

const hasActiveDraft = computed(() => {
  const blocks = activeComposer.value?.draft.value;
  if (!blocks || blocks.length === 0) return false;
  return extractText(blocks).trim().length > 0 || blocks.some((block) => block instanceof ImageBlock);
});

const shortcutLabel = computed(
  () => bridge?.keybinding.value?.formatted.value || formatKeybinding("mod+s"),
);
const saveShortcutLabel = computed(() => formatKeybinding("mod+enter"));

const query = ref("");
const searchInput = ref<InstanceType<typeof SearchInput>>();
const listEl = ref<HTMLOListElement>();
const selectedId = ref<string | null>(null);
const expandedIds = reactive(new Set<string>());

const isCreating = ref(false);
const createText = ref("");
const createInput = ref<HTMLTextAreaElement>();

const editingId = ref<string | null>(null);
const editText = ref("");
let editInputEl: HTMLTextAreaElement | null = null;

const localUndoSnapshot = ref<readonly PromptStashEntry[] | null>(null);
const undoSnapshot = computed({
  get: () => (bridge ? bridge.lastCleared.value : localUndoSnapshot.value),
  set: (value: readonly PromptStashEntry[] | null) => {
    if (bridge) bridge.lastCleared.value = value;
    else localUndoSnapshot.value = value;
  },
});
const now = ref(Date.now());
const clockTimer = setInterval(() => {
  now.value = Date.now();
}, 60_000);
onBeforeUnmount(() => clearInterval(clockTimer));

const filteredEntries = computed(() => {
  const trimmed = query.value.trim().toLowerCase();
  if (!trimmed) return stash.entries.value;
  return stash.entries.value.filter((entry) => entry.text.toLowerCase().includes(trimmed));
});

watch(
  () => stash.entries.value,
  (entries) => {
    if (entries.length > 0 && undoSnapshot.value) {
      undoSnapshot.value = null;
    }
    if (selectedId.value && !entries.some((entry) => entry.id === selectedId.value)) {
      selectedId.value = entries[0]?.id ?? null;
    }
    if (editingId.value && !entries.some((entry) => entry.id === editingId.value)) {
      editingId.value = null;
      editText.value = "";
    }
  },
);

watch(
  () => bridge?.createRequest.value,
  (seq, prev) => {
    if (seq !== undefined && seq !== prev) openCreate();
  },
);

watch(
  () => bridge?.stashActiveRequest.value,
  (seq, prev) => {
    if (seq !== undefined && seq !== prev) stashCurrentDraft();
  },
);

watch(panelVisible, (visible) => {
  if (!visible) return;
  if (!selectedId.value && filteredEntries.value.length > 0) {
    selectedId.value = filteredEntries.value[0]!.id;
  }
});

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((now.value - timestamp) / 1000));
  if (diffSec < 45) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return "Yesterday";
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function lineCountOf(text: string): number {
  if (!text) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

function imageBlocksOf(entry: PromptStashEntry): ImageBlock[] {
  return entry.blocks.filter((block): block is ImageBlock => block instanceof ImageBlock);
}

function formatEntryMeta(entry: PromptStashEntry): string {
  const parts = [formatRelativeTime(entry.updatedAt)];
  const lines = lineCountOf(entry.text);
  if (lines > 1) parts.push(`${lines} lines`);
  if (entry.imageCount > 0) {
    parts.push(entry.imageCount === 1 ? "1 image" : `${entry.imageCount} images`);
  }
  return parts.join(" · ");
}

function openCreate() {
  cancelEdit();
  isCreating.value = true;
  createText.value = "";
  void nextTick(() => createInput.value?.focus());
}

function cancelCreate() {
  isCreating.value = false;
  createText.value = "";
}

function saveCreate() {
  const created = stash.push(createText.value);
  if (created) {
    selectedId.value = created.id;
    undoSnapshot.value = null;
  }
  cancelCreate();
}

function onCreateKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    cancelCreate();
  } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    saveCreate();
  }
}

function stashCurrentDraft() {
  const composer = activeComposer.value;
  if (!composer || !hasActiveDraft.value) return;
  const created = stash.push(composer.draft.value);
  if (created) {
    composer.draft.value = [];
    selectedId.value = created.id;
    undoSnapshot.value = null;
  }
}

function startEdit(entry: PromptStashEntry) {
  cancelCreate();
  editingId.value = entry.id;
  editText.value = entry.text;
  selectedId.value = entry.id;
  void nextTick(() => {
    const el = editInputEl;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
}

function cancelEdit() {
  const id = editingId.value;
  editingId.value = null;
  editText.value = "";
  if (id) focusRow(id);
}

function saveEdit(id: string) {
  const updated = stash.update(id, editText.value);
  editingId.value = null;
  editText.value = "";
  if (updated) {
    selectedId.value = updated.id;
    focusRow(updated.id);
  }
}

function onEditKeydown(event: KeyboardEvent, id: string) {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    cancelEdit();
  } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    saveEdit(id);
  }
}

function applyEntry(entry: PromptStashEntry, mode: "pop" | "copy") {
  const sessionId = activeSessionId.value;
  const composer = activeComposer.value;
  if (!sessionId || !composer) return;

  const target = mode === "pop" ? stash.take(entry.id) : entry;
  if (!target) return;

  composer.draft.value = mergeStashIntoDraft(composer.draft.value, target.blocks);
  if (tabs && (primarySessionIdOf(tabs) !== sessionId || tabs.activeTab.value?.tabId !== "primary")) {
    sessions?.open(sessionId);
  }
  composer.requestFocus({ atEnd: true });
}

function removeEntry(entry: PromptStashEntry) {
  const entries = filteredEntries.value;
  const index = entries.findIndex((item) => item.id === entry.id);
  const nextFocusId = entries[index + 1]?.id ?? entries[index - 1]?.id ?? null;
  stash.remove(entry.id);
  expandedIds.delete(entry.id);
  selectedId.value = nextFocusId;
  if (nextFocusId) focusRow(nextFocusId);
}

function undoClear() {
  if (!undoSnapshot.value) return;
  stash.restore(undoSnapshot.value);
  undoSnapshot.value = null;
}

function onRowClick(entry: PromptStashEntry, event: MouseEvent) {
  if (editingId.value === entry.id) return;
  if (event.altKey) {
    applyEntry(entry, "copy");
    return;
  }
  const alreadySelected = selectedId.value === entry.id;
  selectedId.value = entry.id;
  if (alreadySelected) {
    if (expandedIds.has(entry.id)) expandedIds.delete(entry.id);
    else expandedIds.add(entry.id);
  }
}

function onRowDoubleClick(entry: PromptStashEntry, event: MouseEvent) {
  if (editingId.value === entry.id) return;
  applyEntry(entry, event.altKey ? "copy" : "pop");
}

function focusRow(id: string) {
  void nextTick(() => {
    const row = listEl.value?.querySelector<HTMLElement>(`[data-stash-id="${CSS.escape(id)}"]`);
    row?.focus();
  });
}

function clearSearch() {
  query.value = "";
  searchInput.value?.focus();
}

function onSearchKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && query.value) {
    event.preventDefault();
    clearSearch();
  } else if (event.key === "ArrowDown" && filteredEntries.value.length > 0) {
    event.preventDefault();
    const first = filteredEntries.value[0]!;
    selectedId.value = first.id;
    focusRow(first.id);
  }
}

function onListKeydown(event: KeyboardEvent) {
  if (editingId.value !== null) return;
  const entries = filteredEntries.value;
  if (entries.length === 0) return;

  const activeEl = document.activeElement as HTMLElement | null;
  const rowEl = activeEl?.closest<HTMLElement>("[data-stash-id]");
  const currentId = rowEl?.dataset.stashId ?? selectedId.value;
  const currentIndex = entries.findIndex((item) => item.id === currentId);
  if (currentIndex < 0) return;
  const currentEntry = entries[currentIndex]!;

  if (event.key === "ArrowDown") {
    event.preventDefault();
    const next = entries[Math.min(entries.length - 1, currentIndex + 1)]!;
    selectedId.value = next.id;
    focusRow(next.id);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    if (currentIndex === 0 && searchInput.value) {
      searchInput.value.focus();
      return;
    }
    const prev = entries[Math.max(0, currentIndex - 1)]!;
    selectedId.value = prev.id;
    focusRow(prev.id);
  } else if (event.key === "Home") {
    event.preventDefault();
    const first = entries[0]!;
    selectedId.value = first.id;
    focusRow(first.id);
  } else if (event.key === "End") {
    event.preventDefault();
    const last = entries[entries.length - 1]!;
    selectedId.value = last.id;
    focusRow(last.id);
  } else if (event.key === "Enter" && activeEl === rowEl) {
    event.preventDefault();
    applyEntry(currentEntry, event.altKey ? "copy" : "pop");
  } else if ((event.key === "Delete" || event.key === "Backspace") && activeEl === rowEl) {
    event.preventDefault();
    removeEntry(currentEntry);
  } else if ((event.key === "F2" || (event.key === "e" && !event.metaKey && !event.ctrlKey && !event.altKey)) && activeEl === rowEl) {
    event.preventDefault();
    startEdit(currentEntry);
  }
}
</script>

<template>
  <section class="stash-panel" aria-label="Prompt Stash">
    <div v-if="stash.count.value > 0" class="stash-search">
      <SearchInput
        ref="searchInput"
        v-model="query"
        aria-label="Filter stashed prompts"
        placeholder="Filter stashed prompts"
        @keydown="onSearchKeydown"
      >
        <template #actions>
          <IconButton
            v-if="query"
            icon="i-codicon-clear-all"
            label="Clear Filter"
            @click="clearSearch"
          />
        </template>
      </SearchInput>
    </div>

    <div v-if="undoSnapshot" class="stash-undo-bar" role="status">
      <span class="stash-undo-text">
        Cleared {{ undoSnapshot.length }} {{ undoSnapshot.length === 1 ? "prompt" : "prompts" }}.
      </span>
      <button type="button" class="stash-undo-link" @click="undoClear">Undo</button>
      <IconButton icon="i-codicon-close" label="Dismiss" @click="undoSnapshot = null" />
    </div>

    <div v-if="isCreating" class="stash-editor-box">
      <textarea
        ref="createInput"
        v-model="createText"
        class="stash-textarea"
        rows="3"
        aria-label="New stashed prompt"
        placeholder="Write a prompt to stash for later…"
        @keydown="onCreateKeydown"
      />
      <div class="stash-editor-footer">
        <span class="stash-editor-hint">{{ saveShortcutLabel }} to save</span>
        <div class="stash-editor-actions">
          <Button variant="secondary" @click="cancelCreate">Cancel</Button>
          <Button variant="primary" :disabled="!createText.trim()" @click="saveCreate">Save</Button>
        </div>
      </div>
    </div>

    <div class="stash-body">
      <ol
        v-if="filteredEntries.length"
        ref="listEl"
        class="stash-list"
        role="listbox"
        aria-label="Stashed prompts"
        @keydown="onListKeydown"
      >
        <li
          v-for="entry in filteredEntries"
          :key="entry.id"
          class="stash-list-item"
        >
          <div v-if="editingId === entry.id" class="stash-inline-edit">
            <textarea
              :ref="(el) => { editInputEl = el as HTMLTextAreaElement | null; }"
              v-model="editText"
              class="stash-textarea"
              rows="3"
              aria-label="Edit stashed prompt"
              @keydown="onEditKeydown($event, entry.id)"
            />
            <div class="stash-editor-footer">
              <span class="stash-editor-hint">{{ saveShortcutLabel }} to save</span>
              <div class="stash-editor-actions">
                <Button variant="secondary" @click="cancelEdit">Cancel</Button>
                <Button variant="primary" @click="saveEdit(entry.id)">Save</Button>
              </div>
            </div>
          </div>

          <div
            v-else
            class="stash-row"
            :class="{
              selected: selectedId === entry.id,
              expanded: expandedIds.has(entry.id),
              pinned: entry.pinned,
            }"
            role="option"
            tabindex="0"
            :aria-selected="selectedId === entry.id"
            :data-stash-id="entry.id"
            @click="onRowClick(entry, $event)"
            @dblclick="onRowDoubleClick(entry, $event)"
            @focus="selectedId = entry.id"
          >
            <span
              class="stash-row-icon"
              :class="entry.pinned ? 'i-codicon-pinned is-pinned' : 'i-codicon-comment'"
              aria-hidden="true"
            />
            <div class="stash-row-content">
              <p v-if="entry.text" class="stash-row-text">
                {{ entry.text }}
              </p>
              <p v-else class="stash-row-text is-placeholder">
                {{ entry.imageCount === 1 ? "1 attached image" : `${entry.imageCount} attached images` }}
              </p>

              <div
                v-if="entry.imageCount > 0 && (selectedId === entry.id || expandedIds.has(entry.id))"
                class="stash-row-thumbs"
              >
                <span
                  v-for="(image, idx) in imageBlocksOf(entry)"
                  :key="image.fileId ?? idx"
                  class="stash-thumb"
                >
                  <img
                    v-if="imageSrc(image)"
                    :src="imageSrc(image)"
                    alt=""
                  />
                  <span v-else class="i-codicon-file-media" aria-hidden="true" />
                </span>
              </div>

              <div class="stash-row-footer">
                <span class="stash-row-meta">{{ formatEntryMeta(entry) }}</span>
                <div class="stash-row-actions" @click.stop @dblclick.stop>
                  <IconButton
                    icon="i-codicon-arrow-left"
                    label="Pop into composer (Enter)"
                    :disabled="!activeComposer"
                    @click="applyEntry(entry, 'pop')"
                  />
                  <IconButton
                    icon="i-codicon-copy"
                    label="Insert copy (Alt+Enter)"
                    :disabled="!activeComposer"
                    @click="applyEntry(entry, 'copy')"
                  />
                  <IconButton
                    icon="i-codicon-edit"
                    label="Edit (F2)"
                    @click="startEdit(entry)"
                  />
                  <IconButton
                    :icon="entry.pinned ? 'i-codicon-pinned' : 'i-codicon-pin'"
                    :label="entry.pinned ? 'Unpin' : 'Pin to top'"
                    :active="entry.pinned"
                    @click="stash.togglePin(entry.id)"
                  />
                  <IconButton
                    icon="i-codicon-trash"
                    label="Delete (Del)"
                    @click="removeEntry(entry)"
                  />
                </div>
              </div>
            </div>
          </div>
        </li>
      </ol>

      <div v-else-if="query.trim()" class="stash-empty">
        <p>No stashed prompts match "{{ query.trim() }}".</p>
      </div>

      <div v-else-if="!isCreating" class="stash-empty">
        <p>
          No stashed prompts yet. Press <kbd class="stash-kbd">{{ shortcutLabel }}</kbd> in the chat
          composer to save your draft globally across sessions.
        </p>
        <div class="stash-empty-actions">
          <Button variant="primary" @click="openCreate">New Stash</Button>
          <Button v-if="hasActiveDraft" variant="secondary" @click="stashCurrentDraft">
            Stash Current Draft
          </Button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.stash-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--fg);
  font-size: 13px;
}

.stash-search {
  flex-shrink: 0;
  padding: 4px var(--view-gutter-end, 12px) 6px var(--view-gutter-start, 20px);
}

.stash-undo-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px 4px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--hover);
  font-size: 12px;
}

.stash-undo-text {
  flex: 1;
  min-width: 0;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stash-undo-link {
  border: 0;
  background: transparent;
  padding: 1px 4px;
  color: var(--vscode-textLink-foreground, var(--accent));
  font-size: 12px;
  cursor: pointer;
}

.stash-undo-link:hover {
  text-decoration: underline;
}

.stash-undo-bar :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
}

.stash-editor-box,
.stash-inline-edit {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
}

.stash-textarea {
  width: 100%;
  min-height: 64px;
  max-height: 200px;
  resize: vertical;
  box-sizing: border-box;
  padding: 5px 6px;
  border: 1px solid var(--vscode-input-border, var(--control-border));
  border-radius: 2px;
  background: var(--vscode-input-background, var(--input));
  color: var(--vscode-input-foreground, var(--fg));
  font: inherit;
  font-size: 13px;
  line-height: 1.4;
}

.stash-textarea::placeholder {
  color: var(--vscode-input-placeholderForeground, var(--subtle));
}

.stash-textarea:focus {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}

.stash-editor-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.stash-editor-hint {
  font-size: 11px;
  color: var(--muted);
}

.stash-editor-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.stash-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.stash-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.stash-list-item {
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
}

.stash-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 12px;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}

.stash-row:hover:not(.selected) {
  background: var(--hover);
}

.stash-row.selected {
  background: var(--selected);
  color: var(--selected-fg);
}

.stash-list:focus-within .stash-row.selected {
  background: var(--active-selection);
  color: var(--active-selection-fg);
}

.stash-row:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.stash-row-icon {
  flex-shrink: 0;
  width: 16px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: var(--muted);
}

.stash-row-icon.is-pinned {
  color: var(--vscode-textLink-foreground, var(--accent));
}

.stash-row.selected .stash-row-icon {
  color: inherit;
}

.stash-row-content {
  flex: 1;
  min-width: 0;
}

.stash-row-text {
  margin: 0;
  font-size: 13px;
  line-height: 18px;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  white-space: pre-wrap;
}

.stash-row.expanded .stash-row-text {
  display: block;
  -webkit-line-clamp: unset;
  overflow: visible;
  user-select: text;
  -webkit-user-select: text;
}

.stash-row-text.is-placeholder {
  font-style: italic;
  opacity: 0.78;
}

.stash-row-thumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}

.stash-thumb {
  width: 30px;
  height: 30px;
  border-radius: 2px;
  border: 1px solid var(--border);
  background: var(--input);
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
}

.stash-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.stash-row-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 22px;
  margin-top: 2px;
}

.stash-row-meta {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 16px;
  opacity: 0.72;
  font-variant-numeric: tabular-nums;
}

.stash-row-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 1px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 80ms ease;
}

.stash-row:hover .stash-row-actions,
.stash-row:focus-within .stash-row-actions,
.stash-row.selected .stash-row-actions {
  opacity: 1;
  pointer-events: auto;
}

.stash-row-actions :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
  border-radius: 3px;
}

.stash-row-actions :deep(.icon-button:disabled) {
  opacity: 0.4;
  cursor: default;
}

.stash-empty {
  padding: 12px 16px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.stash-empty p {
  margin: 0;
}

.stash-empty-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.stash-kbd {
  display: inline-block;
  padding: 0 4px;
  border: 1px solid var(--control-border);
  border-radius: 2px;
  background: var(--input);
  color: var(--fg);
  font-family: inherit;
  font-size: 11px;
  line-height: 17px;
}
</style>

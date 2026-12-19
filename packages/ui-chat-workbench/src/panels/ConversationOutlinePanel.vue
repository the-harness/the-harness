<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: List, IconLabel, InputBox
  Adaptation: Compact 22px conversation turn outline with filter InputBox, keyboard navigation, and active-turn list selection.
-->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from "vue";
import {
  getMessageText,
  UiChatTranscriptService,
  type ChatTurnOutlineEntry,
} from "@harness/chat-transcript/ui";
import { UserMessage, type MessageId } from "@harness/llm";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { IconButton } from "@harness/ui-components-base";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiTabsService } from "@harness/ui-tabs";
import { ViewVisibility } from "@harness/ui-components-view";

const sessions = useOptionalService(UiSessionManagerService);
const chatManager = useOptionalService(UiChatManagerService);
const tabs = useService(UiTabsService);
const panelVisible = inject(
  ViewVisibility,
  computed(() => true),
);

const currentSession = computed(() => sessions?.current.value);
watch(
  () => currentSession.value?.id,
  (id, _previous, onCleanup) => {
    if (id && chatManager) onCleanup(chatManager.retain(id));
  },
  { immediate: true },
);
const transcriptRef = computed(() => {
  const session = currentSession.value;
  if (!session || session.draft || !chatManager) return undefined;
  return chatManager.scope(session.id).getOptional(UiChatTranscriptService);
});

let outlineRequest = 0;
const loading = ref(false);
const error = ref(false);
const query = ref("");
const history = ref<readonly ChatTurnOutlineEntry[]>([]);
const searchInput = ref<HTMLInputElement>();
const listEl = ref<HTMLOListElement>();
const activeTurnId = computed(() => transcriptRef.value?.activeTurnId.value);

const turns = computed(() => {
  const entries = new Map(history.value.map((turn) => [turn.id, turn]));
  const messages = transcriptRef.value?.messages.value ?? [];
  for (const message of messages) {
    if (message instanceof UserMessage) {
      entries.set(message.id, {
        id: message.id,
        label: getMessageText(message).replace(/\s+/g, " ").trim().slice(0, 160) || "User message",
      });
    }
  }
  const all = [...entries.values()].map((turn, index) => ({
    ...turn,
    index: index + 1,
  }));
  const trimmed = query.value.trim().toLowerCase();
  return trimmed ? all.filter((turn) => turn.label.toLowerCase().includes(trimmed)) : all;
});

async function loadOutline(transcript: UiChatTranscriptService) {
  const request = ++outlineRequest;
  loading.value = true;
  error.value = false;
  try {
    const loaded = await transcript.loadTurnOutline();
    if (transcriptRef.value === transcript && outlineRequest === request) {
      history.value = loaded;
    }
  } catch {
    if (transcriptRef.value === transcript && outlineRequest === request) {
      error.value = true;
    }
  } finally {
    if (transcriptRef.value === transcript && outlineRequest === request) {
      loading.value = false;
    }
  }
}

watch(
  [transcriptRef, panelVisible],
  ([transcript, visible], [previousTranscript]) => {
    if (transcript !== previousTranscript) {
      outlineRequest++;
      history.value = [];
      loading.value = false;
      error.value = false;
    }
    if (transcript && visible) {
      void loadOutline(transcript);
    }
  },
  { immediate: true },
);

function jumpToTurn(id: MessageId) {
  const session = currentSession.value;
  const transcript = transcriptRef.value;
  if (!session || !transcript) return;
  if (
    tabs.primaryTarget.value?.kind !== "session" ||
    tabs.primaryTarget.value?.id !== session.id
  ) {
    tabs.openPrimary("session", session.id);
  }
  transcript.requestJumpToTurn(id);
}

function clearSearch() {
  query.value = "";
  searchInput.value?.focus();
}

function onSearchKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && query.value) {
    event.preventDefault();
    clearSearch();
  } else if (event.key === "ArrowDown") {
    const first = listEl.value?.querySelector<HTMLButtonElement>(".outline-item");
    if (first) {
      event.preventDefault();
      first.focus();
    }
  }
}

function onListKeydown(event: KeyboardEvent) {
  const items = [...(listEl.value?.querySelectorAll<HTMLButtonElement>(".outline-item") ?? [])];
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  if (current < 0 || !items.length) return;
  let nextIndex = -1;
  if (event.key === "ArrowDown") nextIndex = Math.min(items.length - 1, current + 1);
  else if (event.key === "ArrowUp") nextIndex = Math.max(0, current - 1);
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = items.length - 1;
  if (nextIndex >= 0 && nextIndex !== current) {
    event.preventDefault();
    items[nextIndex]?.focus();
  }
}

function retry() {
  if (transcriptRef.value) void loadOutline(transcriptRef.value);
}

watch(
  [activeTurnId, panelVisible],
  async ([id, visible]) => {
    if (!id || !visible) return;
    await nextTick();
    const activeButton = [...(listEl.value?.querySelectorAll<HTMLElement>("[data-turn-id]") ?? [])]
      .find((el) => el.dataset.turnId === id);
    activeButton?.scrollIntoView({ block: "nearest" });
  },
  { flush: "post" },
);
</script>

<template>
  <section class="outline-panel" aria-label="Conversation outline">
    <div class="outline-search">
      <div class="outline-search-field">
        <input
          ref="searchInput"
          v-model="query"
          type="search"
          aria-label="Filter turns"
          placeholder="Filter turns"
          @keydown="onSearchKeydown"
        />
        <IconButton
          v-if="query"
          icon="i-codicon-clear-all"
          label="Clear Filter"
          @click="clearSearch"
        />
      </div>
    </div>

    <div class="outline-body">
      <p v-if="!transcriptRef" class="outline-empty">
        No turns in this conversation yet.
      </p>
      <p v-else-if="loading && !turns.length" class="outline-empty" role="status">
        Loading turns…
      </p>
      <div v-else-if="error" class="outline-empty" role="alert">
        <p>Turns could not be loaded.</p>
        <button type="button" class="outline-retry" @click="retry">Retry</button>
      </div>
      <ol v-else-if="turns.length" ref="listEl" class="outline-list" @keydown="onListKeydown">
        <li v-for="turn in turns" :key="turn.id" class="outline-row">
          <button
            type="button"
            class="outline-item"
            :class="{ selected: turn.id === activeTurnId }"
            :data-turn-id="turn.id"
            :title="turn.label"
            :aria-current="turn.id === activeTurnId ? 'location' : undefined"
            @click="jumpToTurn(turn.id)"
          >
            <span class="i-codicon-comment outline-icon" aria-hidden="true" />
            <span class="outline-label">{{ turn.label }}</span>
            <span class="outline-index">#{{ turn.index }}</span>
          </button>
        </li>
      </ol>
      <p v-else class="outline-empty">
        {{ query.trim() ? "No matching turns." : "No turns in this conversation yet." }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.outline-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--fg);
  font-size: 13px;
}

.outline-search {
  flex-shrink: 0;
  padding: 4px 12px 6px;
}

.outline-search-field {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  padding: 2px 2px 2px 6px;
  border: 1px solid var(--vscode-input-border, var(--control-border));
  border-radius: 2px;
  background: var(--vscode-input-background, var(--input));
  color: var(--vscode-input-foreground, var(--fg));
}

.outline-search-field:focus-within {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}

.outline-search-field :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
  border-radius: 2px;
}

.outline-search input {
  flex: 1;
  min-width: 0;
  height: 20px;
  line-height: 20px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font-size: 13px;
}

.outline-search input::placeholder {
  color: var(--vscode-input-placeholderForeground, var(--subtle));
}

.outline-search input:focus-visible {
  outline: none;
}

.outline-search input::-webkit-search-cancel-button {
  appearance: none;
}

.outline-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.outline-list {
  list-style: none;
  margin: 0;
  padding: 0;
  user-select: none;
  -webkit-user-select: none;
}

.outline-row {
  height: 22px;
  line-height: 22px;
}

.outline-item {
  width: 100%;
  height: 22px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font-size: 13px;
  line-height: 22px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
}

.outline-item:hover:not(.selected) {
  background: var(--hover);
}

.outline-item.selected {
  background: var(--selected);
  color: var(--selected-fg);
}

.outline-list:focus-within .outline-item.selected {
  background: var(--active-selection);
  color: var(--active-selection-fg);
}

.outline-item:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.outline-icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  font-size: 14px;
  color: var(--muted);
}

.outline-item.selected .outline-icon {
  color: inherit;
}

.outline-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.outline-index {
  flex-shrink: 0;
  margin-left: 8px;
  font-size: 0.9em;
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}

.outline-empty {
  padding: 8px 12px 10px 20px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.outline-retry {
  margin-top: 6px;
  padding: 2px 10px;
  border: 1px solid var(--control-border);
  border-radius: 2px;
  background: var(--button);
  color: var(--strong);
  font-size: 12px;
  cursor: pointer;
}

.outline-retry:hover {
  background: var(--button-hover);
}

.outline-retry:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}
</style>

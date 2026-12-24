<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: QuickPick, QuickInputShell, HighlightedLabel, KeybindingLabel. Adaptation: editable Quick Access prefixes, Reka focus management, and isolated keycap styles with equal single-key widths, viewport-bounded result scrolling, combobox-owned keyboard focus, and shrinkable labels that preserve shortcut chords. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, ref, watch, nextTick } from "vue";
import {
  DialogRoot,
  DialogPortal,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "reka-ui";
import type { QuickAccessItem } from "../quickAccess.ts";
const open = defineModel<boolean>({ default: false });
const query = defineModel<string>("query", { default: ">" });
const props = withDefaults(defineProps<{
  commands: QuickAccessItem[];
  search?: string;
  label?: string;
  placeholder?: string;
  emptyText?: string;
  loading?: boolean;
  hint?: string;
}>(), {
  label: "Search commands",
  placeholder: "Type the name of a command to run.",
  emptyText: "No matching commands.",
});
const emit = defineEmits<{ accept: [] }>();
const input = ref<HTMLInputElement>();
// A retired selection stays clear until the user navigates or changes the search.
const selectedId = ref<string | null>();
const list = ref<HTMLElement>();
let previousFocus: HTMLElement | undefined;
let pendingCommand: QuickAccessItem | undefined;

interface MatchedPart {
  text: string;
  highlight: boolean;
}

function matchCommand(
  title: string,
  search: string,
): { parts: MatchedPart[]; score: number } | null {
  if (!search) return { parts: [{ text: title, highlight: false }], score: 0 };
  const lowerTitle = title.toLowerCase();
  const lowerSearch = search.toLowerCase();
  const contiguous = lowerTitle.indexOf(lowerSearch);
  if (contiguous !== -1) {
    const parts: MatchedPart[] = [];
    if (contiguous > 0) parts.push({ text: title.slice(0, contiguous), highlight: false });
    parts.push({
      text: title.slice(contiguous, contiguous + search.length),
      highlight: true,
    });
    if (contiguous + search.length < title.length) {
      parts.push({ text: title.slice(contiguous + search.length), highlight: false });
    }
    return { parts, score: contiguous === 0 ? 3 : 2 };
  }
  const indices: number[] = [];
  let cursor = 0;
  for (let i = 0; i < lowerSearch.length; i++) {
    const ch = lowerSearch[i]!;
    const found = lowerTitle.indexOf(ch, cursor);
    if (found === -1) return null;
    indices.push(found);
    cursor = found + 1;
  }
  const parts: MatchedPart[] = [];
  let pos = 0;
  for (const idx of indices) {
    if (idx > pos) parts.push({ text: title.slice(pos, idx), highlight: false });
    const prev = parts.at(-1);
    if (prev?.highlight) prev.text += title[idx]!;
    else parts.push({ text: title[idx]!, highlight: true });
    pos = idx + 1;
  }
  if (pos < title.length) parts.push({ text: title.slice(pos), highlight: false });
  return { parts, score: 1 };
}

const results = computed(() => {
  const cleaned = props.search ?? query.value.replace(/^>/, "").trim();
  const matched = props.commands
    .map((command) => {
      const match = matchCommand(command.title, cleaned);
      if (match) return { command, parts: match.parts, score: match.score };
      const pathMatch = command.searchText && matchCommand(command.searchText, cleaned);
      return pathMatch ? { command, parts: [{ text: command.title, highlight: false }], score: 0 } : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  if (cleaned) matched.sort((a, b) => b.score - a.score);
  return matched;
});

const selected = computed(() =>
  results.value.findIndex(({ command }) => command.id === selectedId.value),
);

function selectFirstResult() {
  selectedId.value = results.value[0]?.command.id;
}

watch(
  results,
  (entries) => {
    const id = selectedId.value;
    if (id === undefined) selectFirstResult();
    else if (id !== null && !entries.some(({ command }) => command.id === id)) {
      selectedId.value = props.loading ? undefined : null;
    }
  },
  { immediate: true },
);

const INITIAL_RENDER_LIMIT = 60;
const RENDER_CHUNK_SIZE = 60;
const renderLimit = ref(INITIAL_RENDER_LIMIT);
const visibleResults = computed(() => results.value.slice(0, renderLimit.value));

function onListScroll(event: Event) {
  const el = event.currentTarget as HTMLElement | null;
  if (!el || renderLimit.value >= results.value.length) return;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 200) {
    renderLimit.value = Math.min(results.value.length, renderLimit.value + RENDER_CHUNK_SIZE);
  }
}

watch(selected, (idx) => {
  if (idx >= renderLimit.value - 10 && renderLimit.value < results.value.length) {
    renderLimit.value = Math.min(results.value.length, idx + RENDER_CHUNK_SIZE);
  }
});

watch(open, (value, _, cleanup) => {
  if (value && document.activeElement instanceof HTMLElement) {
    previousFocus = document.activeElement;
  }
  if (value) {
    renderLimit.value = INITIAL_RENDER_LIMIT;
    selectFirstResult();
    const blur = () => { open.value = false; };
    window.addEventListener("blur", blur);
    cleanup(() => window.removeEventListener("blur", blur));
  }
}, { immediate: true });
watch(selected, async (idx, prev) => {
  if (!open.value || idx === prev || idx <= 0) return;
  await nextTick();
  list.value?.querySelector<HTMLElement>(`#command-${idx}`)?.scrollIntoView({ block: "nearest" });
});
watch(query, () => {
  renderLimit.value = INITIAL_RENDER_LIMIT;
  selectedId.value = undefined;
  selectFirstResult();
  if (list.value) list.value.scrollTop = 0;
});
watch([open, () => results.value[selected.value]?.command], ([visible, command]) => {
  if (visible) command?.preview?.();
}, { immediate: true });
function focusInput() {
  input.value?.focus();
  const prefixLength = /^[>@:?]/.test(query.value) ? 1 : 0;
  input.value?.setSelectionRange(prefixLength, query.value.length);
}
function run(command?: QuickAccessItem) {
  if (!command) return;
  if (command.prefix !== undefined) {
    query.value = command.prefix;
    void nextTick(focusInput);
    return;
  }
  emit("accept");
  pendingCommand = command;
  open.value = false;
}
function closeAutoFocus(event: Event) {
  const command = pendingCommand;
  pendingCommand = undefined;
  event.preventDefault();
  const closing = event.target;
  void nextTick(() => {
    const active = document.activeElement;
    if (
      (active === document.body || (closing instanceof HTMLElement && closing.contains(active))) &&
      previousFocus?.isConnected
    ) {
      previousFocus.focus({ preventScroll: true });
    }
    command?.run();
  });
}
function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  switch (event.key) {
    case "ArrowDown":
      move(1);
      break;
    case "ArrowUp":
      move(-1);
      break;
    case "PageDown":
      moveTo(selected.value + 8);
      break;
    case "PageUp":
      moveTo(selected.value - 8);
      break;
    case "Home":
      if (!event.ctrlKey) return;
      moveTo(0);
      break;
    case "End":
      if (!event.ctrlKey) return;
      moveTo(results.value.length - 1);
      break;
    case "Enter":
      run(results.value[selected.value]?.command);
      break;
    default:
      return;
  }
  event.preventDefault();
}
function move(delta: number) {
  const size = results.value.length;
  if (!size) return;
  const index = selected.value;
  moveTo(index === -1 ? (delta > 0 ? 0 : size - 1) : (index + delta + size) % size);
}
function moveTo(index: number) {
  const entries = results.value;
  const entry = entries[Math.max(0, Math.min(entries.length - 1, index))];
  if (!entry) return;
  selectedId.value = entry.command.id;
  void nextTick(() => {
    list.value?.querySelector<HTMLElement>(`#command-${selected.value}`)?.scrollIntoView({
      block: "nearest",
    });
  });
}
function shortcutKeys(shortcut?: { readonly formatted: { readonly value: string } }) {
  const value = shortcut?.formatted.value;
  return value ? value.split(/\s+/).filter(Boolean) : [];
}
</script>
<template>
  <DialogRoot v-model:open="open" :modal="false"
    ><DialogPortal
      ><DialogContent
        class="command-palette"
        @close-auto-focus="closeAutoFocus"
        @open-auto-focus="(event) => { event.preventDefault(); focusInput(); }"
        @escape-key-down="
          (event) => {
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }
        "
        ><DialogTitle class="sr-only">Quick Access</DialogTitle
        ><DialogDescription class="sr-only"
          >Search files and commands, or type @ for symbols, : for a line, and ? for help. Use arrow keys to select and Enter to open.</DialogDescription
        >
        <div class="command-input">
          <input
            ref="input"
            v-model="query"
            :aria-label="label"
            :placeholder="placeholder"
            role="combobox"
            aria-expanded="true"
            aria-controls="commands"
            :aria-activedescendant="results[selected] ? `command-${selected}` : undefined"
            spellcheck="false"
            autocomplete="off"
            @keydown="onKeydown"
          />
        </div>
        <div id="commands" ref="list" class="command-results" role="listbox" :aria-label="label" :aria-busy="loading" @scroll.passive="onListScroll">
          <button
            v-for="(entry, index) in visibleResults"
            :id="`command-${index}`"
            :key="entry.command.id"
            type="button"
            role="option"
            tabindex="-1"
            :aria-selected="index === selected"
            :class="{ selected: index === selected, 'command-help': entry.command.prefix !== undefined }"
            @mousemove="selectedId = entry.command.id"
            @click="run(entry.command)"
          >
            <span v-if="entry.command.icon" :class="entry.command.icon" aria-hidden="true" /><span class="command-label" :class="{ 'has-description': entry.command.description }" :title="entry.command.title"
              ><template v-for="(part, partIndex) in entry.parts" :key="partIndex"
                ><span v-if="part.highlight" class="highlight">{{ part.text }}</span
                ><template v-else>{{ part.text }}</template></template
              ></span
            ><span v-if="entry.command.description" class="command-description" :title="entry.command.description">{{ entry.command.description }}</span
            ><span class="spacer" /><span
              v-if="entry.command.shortcut?.formatted.value"
              class="command-keybinding"
              :aria-label="entry.command.shortcut.formatted.value"
              :title="entry.command.shortcut.formatted.value"
              ><span
                v-for="(key, keyIndex) in shortcutKeys(entry.command.shortcut)"
                :key="keyIndex"
                class="command-key"
                >{{ key }}</span
              ></span
            >
          </button>
          <p v-if="!results.length" class="empty-hint" role="status">{{ loading ? "Searching…" : emptyText }}</p>
          <p v-else-if="hint" class="empty-hint" role="status">{{ hint }}</p>
        </div>
      </DialogContent></DialogPortal
    ></DialogRoot
  >
</template>

<style scoped>
.command-palette {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 12px);
  box-sizing: border-box;
  overflow: hidden;
}
.command-results {
  min-height: 0;
  overscroll-behavior: contain;
}
.command-input {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 6px;
  border: 1px solid var(--selection-border);
  border-radius: 4px;
  background: var(--input);
  margin-bottom: 4px;
}
.command-input > span {
  color: var(--accent);
}
.command-input input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  outline: none;
  font-size: 13px;
}
.command-help .command-label {
  width: 16px;
  text-align: center;
}
.command-help .command-description {
  color: inherit;
  font-size: 13px;
}
.command-description {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-size: 12px;
}
.command-results button.selected .command-description {
  color: inherit;
  opacity: 0.8;
}
.command-label {
  flex-shrink: 1;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.command-label.has-description {
  max-width: 75%;
}
.command-label .highlight {
  font-weight: 700;
  color: var(--accent);
}
.command-results button.selected .command-label .highlight {
  color: var(--quick-input-focus-fg);
}
.empty-hint {
  padding: 22px 14px;
  text-align: center;
  color: var(--muted);
  font-size: 12px;
}

.command-keybinding {
  display: inline-flex;
  flex-shrink: 1;
  min-width: 0;
  max-width: 45%;
  overflow: hidden;
  align-items: center;
  gap: 2px;
  color: inherit;
}
.command-key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-width: 22px;
  height: 18px;
  padding: 0 4px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--hover);
  color: inherit;
  font-size: 11px;
  line-height: 14px;
}
.command-results button:is(.selected, :hover) .command-key {
  background: transparent;
  border-color: color-mix(in srgb, currentColor 30%, transparent);
}
</style>

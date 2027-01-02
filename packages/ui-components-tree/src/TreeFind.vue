<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: TreeView, FindInput, ActionBar
  Adaptation: Classic find widget with local query history and focus return.
  Behavior follows VS Code b0cde0ca5a61c7980ff9045ddd201ce968410e85, abstractTree.ts.
-->
<script setup lang="ts">
import { IconButton } from "@harness/ui-components-base";
import { nextTick, ref } from "vue";
import { isFindKey } from "./internal/keyboard";

defineProps<{ count: number }>();
const open = defineModel<boolean>("open", { required: true });
const pattern = defineModel<string>("pattern", { required: true });
const filter = defineModel<boolean>("filter", { required: true });
const fuzzy = defineModel<boolean>("fuzzy", { required: true });
const emit = defineEmits<{ returnFocus: [] }>();
const input = ref<HTMLInputElement>();
let previous = "";
let history: string[] = [];
let cursor = 0;
let draft = "";

function show() {
  if (!open.value) {
    open.value = true;
    pattern.value = previous;
    cursor = history.length;
  }
  void nextTick(() => {
    input.value?.focus({ preventScroll: true });
    input.value?.select();
  });
}
function close(restoreFocus = true) {
  if (!open.value) return;
  previous = pattern.value;
  open.value = false;
  pattern.value = "";
  if (restoreFocus) emit("returnFocus");
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (isFindKey(event)) {
    event.preventDefault();
    show();
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === "Escape") {
    event.preventDefault();
    close();
    return;
  }
  if (event.target !== input.value) return;
  if (!["ArrowUp", "ArrowDown", "Enter"].includes(event.key)) return;
  event.preventDefault();
  if (event.key === "ArrowUp") {
    if (!cursor) return;
    if (cursor === history.length) draft = pattern.value;
    pattern.value = history[--cursor];
  } else if (event.key === "ArrowDown" && cursor < history.length) {
    pattern.value = history[++cursor] ?? draft;
  } else {
    if (pattern.value) {
      history = [...history.filter((item) => item !== pattern.value), pattern.value].slice(-100);
    }
    cursor = history.length;
    emit("returnFocus");
  }
}
defineExpose({ show, close });
</script>

<template>
  <div
    v-if="open" class="vc-tree-find" role="search" aria-label="Find in tree"
    @keydown.stop="keydown" @keyup.stop @contextmenu.stop
  >
    <div class="field" :class="{ invalid: pattern && !count }">
      <input
        ref="input"
        v-model="pattern"
        type="text"
        aria-label="Find in tree"
        :placeholder="filter ? 'Type to filter' : 'Type to search'"
        :aria-invalid="!!pattern && !count"
        autocomplete="off"
        spellcheck="false"
        @input="cursor = history.length"
      />
      <IconButton
        icon="i-codicon-list-filter" label="Filter" :active="filter"
        @click="filter = !filter; input?.focus({ preventScroll: true })"
      />
      <IconButton
        icon="i-codicon-search-fuzzy" label="Fuzzy Match" :active="fuzzy"
        @click="fuzzy = !fuzzy; input?.focus({ preventScroll: true })"
      />
    </div>
    <IconButton icon="i-codicon-close" label="Close" @click="close()" />
    <span role="status" :class="{ 'vc-tree-announcement': !pattern || count }">{{
      !pattern ? "" : count ? `${count} ${count === 1 ? "result" : "results"}` : "No results found."
    }}</span>
  </div>
</template>

<style scoped>
.vc-tree-find {
  position: sticky;
  top: 0;
  z-index: 15;
  display: flex;
  align-items: center;
  gap: 4px;
  height: var(--vc-tree-find-height);
  width: calc(100% - 16px);
  max-width: 208px;
  margin: 0 10px 0 auto;
  padding: 3px;
  border: 1px solid var(--vscode-widget-border, transparent);
  border-radius: 0 0 4px 4px;
  background: var(--vscode-listFilterWidget-background, var(--raised));
  box-shadow: 0 0 8px 2px var(--vscode-listFilterWidget-shadow, var(--shadow));
}
.field {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  height: 23px;
  padding: 1px;
  background: var(--vscode-input-background, var(--input));
  border: 1px solid var(--vscode-input-border, transparent);
}
.field:focus-within {
  border-color: var(--selection-border);
}
.field.invalid {
  border-color: var(--vscode-listFilterWidget-noMatchesOutline, var(--warning-fg));
}
input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  background: transparent;
  outline: none;
  padding: 0 3px;
  font-size: 13px;
}
.vc-tree-find :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
  color: var(--vscode-icon-foreground, var(--fg));
}
.vc-tree-find :deep(.icon-button.active) {
  background: var(--vscode-inputOption-activeBackground, var(--active-selection));
  outline: 1px solid var(--vscode-inputOption-activeBorder, var(--selection-border));
  outline-offset: -1px;
  color: var(--vscode-inputOption-activeForeground, var(--active-selection-fg));
}
[role="status"] {
  position: absolute;
  top: 100%;
  left: 3px;
  right: 27px;
  font-size: 12px;
  padding: 3px 6px;
  background: var(--warning-bg);
  color: var(--warning-fg);
  border: 1px solid var(--vscode-inputValidation-warningBorder, var(--warning-fg));
}
.vc-tree-announcement {
  clip-path: inset(50%);
  height: 1px;
  overflow: hidden;
}
</style>

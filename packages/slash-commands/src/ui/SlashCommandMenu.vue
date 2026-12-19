<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: QuickInputShell, List. Adaptation: Theme-aware slash command autocomplete popup aligned to Classic workbench surface, focus selection, and control tokens. -->
<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import type { UiSlashCommand } from "./index.ts";

const props = defineProps<{
  id?: string;
  items: readonly UiSlashCommand[];
  activeIndex: number;
}>();

const emit = defineEmits<{
  select: [command: UiSlashCommand];
  hover: [index: number];
  dismiss: [];
}>();

const listRef = ref<HTMLElement | null>(null);

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    emit("dismiss");
    return;
  }
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  const items = Array.from(listRef.value?.querySelectorAll<HTMLElement>("[data-slash-index]") ?? []);
  const current = items.indexOf(event.target as HTMLElement);
  if (current === -1 || items.length === 0) return;
  const index = event.key === "ArrowDown" ? (current + 1) % items.length
    : event.key === "ArrowUp" ? (current - 1 + items.length) % items.length
    : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
  if (index === -1) return;
  event.preventDefault();
  emit("hover", index);
  items[index]?.focus();
}

watch(
  [() => props.activeIndex, () => props.items],
  async ([index]) => {
    await nextTick();
    const container = listRef.value;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`[data-slash-index="${index}"]`);
    el?.scrollIntoView({ block: "nearest" });
  },
);
</script>

<template>
  <div
    v-if="items.length > 0"
    :id="id"
    ref="listRef"
    class="slash-command-menu"
    role="listbox"
    aria-label="Slash commands"
    @keydown="onKeydown"
  >
    <button
      v-for="(item, index) in items"
      :key="item.name"
      :id="id ? `${id}-${index}` : undefined"
      type="button"
      class="slash-command-item"
      :class="{ active: index === activeIndex }"
      :data-slash-index="index"
      role="option"
      :aria-selected="index === activeIndex"
      @mousedown.prevent
      @click="emit('select', item)"
      @mouseenter="emit('hover', index)"
    >
      <span class="slash-command-main">
        <span class="slash-command-name">/{{ item.name }}</span>
        <span v-if="item.argumentHint" class="slash-command-hint">{{ item.argumentHint }}</span>
      </span>
      <span class="slash-command-meta">
        <span class="slash-command-desc">{{ item.description }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.slash-command-menu {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 6px);
  z-index: 40;
  max-height: min(280px, 45vh);
  overflow-y: auto;
  padding: 4px;
  border-radius: 4px;
  border: 1px solid var(--control-border);
  background: var(--raised);
  color: var(--fg);
  box-shadow: 0 5px 20px var(--shadow);
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.slash-command-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 22px;
  padding: 2px 8px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}

.slash-command-item:hover:not(.active) {
  background: var(--hover);
}

.slash-command-item.active {
  background: var(--quick-input-focus-bg);
  color: var(--quick-input-focus-fg);
  outline: 1px solid var(--contrast-active-border, transparent);
  outline-offset: -1px;
}

.slash-command-main {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  flex-shrink: 1;
  flex-wrap: wrap;
  row-gap: 0;
}

.slash-command-name {
  overflow-wrap: anywhere;
  min-width: 0;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-weight: 600;
  color: var(--accent);
}

.slash-command-hint {
  overflow-wrap: anywhere;
  min-width: 0;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 11px;
  color: var(--muted);
}

.slash-command-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
  justify-content: flex-end;
}

.slash-command-desc {
  color: var(--muted);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.slash-command-item.active .slash-command-name,
.slash-command-item.active .slash-command-hint,
.slash-command-item.active .slash-command-desc {
  color: var(--quick-input-focus-fg);
}

.slash-command-item.active .slash-command-hint,
.slash-command-item.active .slash-command-desc {
  opacity: 0.85;
}
</style>

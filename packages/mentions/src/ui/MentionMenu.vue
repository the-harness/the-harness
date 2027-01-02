<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import type { MentionMenuEntry } from "./index.ts";

const props = defineProps<{
  id?: string;
  items: readonly MentionMenuEntry[];
  activeIndex: number;
}>();

const emit = defineEmits<{
  select: [item: MentionMenuEntry];
  hover: [index: number];
  dismiss: [];
}>();

const listRef = ref<HTMLElement | null>(null);

function splitHighlight(
  label: string,
  ranges?: readonly (readonly [number, number])[],
): Array<{ text: string; hit: boolean }> {
  if (!ranges?.length) return [{ text: label, hit: false }];
  const parts: Array<{ text: string; hit: boolean }> = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) parts.push({ text: label.slice(cursor, start), hit: false });
    if (end > start) parts.push({ text: label.slice(start, end), hit: true });
    cursor = Math.max(cursor, end);
  }
  if (cursor < label.length) parts.push({ text: label.slice(cursor), hit: false });
  return parts;
}

watch([() => props.activeIndex, () => props.items], async ([index]) => {
  await nextTick();
  listRef.value?.querySelector<HTMLElement>(`[data-mention-index="${index}"]`)?.scrollIntoView({
    block: "nearest",
  });
});
</script>

<template>
  <div
    v-if="items.length > 0"
    :id="id"
    ref="listRef"
    class="mention-menu"
    role="listbox"
    aria-label="Mentions"
  >
    <button
      v-for="(item, index) in items"
      :key="`${item.providerLabel ?? ''}:${item.id}`"
      :id="id ? `${id}-${index}` : undefined"
      type="button"
      class="mention-item"
      :class="{ active: index === activeIndex }"
      :data-mention-index="index"
      role="option"
      :aria-selected="index === activeIndex"
      @mousedown.prevent
      @click="emit('select', item)"
      @mouseenter="emit('hover', index)"
    >
      <span class="mention-main">
        <span v-if="item.icon" class="mention-icon" :class="item.icon" aria-hidden="true" />
        <span class="mention-label">
          <template v-for="(part, pi) in splitHighlight(item.label, item.matchRanges)" :key="pi">
            <mark v-if="part.hit" class="mention-hit">{{ part.text }}</mark>
            <template v-else>{{ part.text }}</template>
          </template>
        </span>
      </span>
      <span class="mention-meta">
        <span v-if="item.description" class="mention-desc">{{ item.description }}</span>
        <span v-if="item.providerLabel" class="mention-provider">{{ item.providerLabel }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.mention-menu {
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

.mention-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 24px;
  padding: 3px 8px;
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

.mention-item:hover:not(.active) {
  background: var(--hover);
}

.mention-item.active {
  background: var(--quick-input-focus-bg);
  color: var(--quick-input-focus-fg);
  outline: 1px solid var(--contrast-active-border, transparent);
  outline-offset: -1px;
}

.mention-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.mention-icon {
  flex-shrink: 0;
  color: var(--muted);
  font-size: 13px;
}

.mention-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mention-hit {
  background: transparent;
  color: var(--accent);
  font-weight: 600;
}

.mention-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  max-width: 45%;
}

.mention-desc {
  color: var(--muted);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mention-provider {
  color: var(--subtle);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.mention-item.active .mention-icon,
.mention-item.active .mention-desc,
.mention-item.active .mention-provider,
.mention-item.active .mention-hit {
  color: var(--quick-input-focus-fg);
}
</style>

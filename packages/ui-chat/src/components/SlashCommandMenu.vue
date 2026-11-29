<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { SkillSlashCommand, type ChatSlashCommand } from "../types.ts";

const props = defineProps<{
  items: readonly ChatSlashCommand[];
  activeIndex: number;
}>();

const emit = defineEmits<{
  select: [command: ChatSlashCommand];
  hover: [index: number];
}>();

const listRef = ref<HTMLElement | null>(null);

watch(
  () => props.activeIndex,
  async (index) => {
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
    ref="listRef"
    class="slash-command-menu"
    role="listbox"
    aria-label="Slash commands"
  >
    <button
      v-for="(item, index) in items"
      :key="`${item instanceof SkillSlashCommand ? 'skill' : 'builtin'}:${item.name}`"
      type="button"
      class="slash-command-item"
      :class="{ active: index === activeIndex }"
      :data-slash-index="index"
      role="option"
      :aria-selected="index === activeIndex"
      @mousedown.prevent="emit('select', item)"
      @mouseenter="emit('hover', index)"
    >
      <span class="slash-command-main">
        <span class="slash-command-name">/{{ item.name }}</span>
        <span v-if="item.argumentHint" class="slash-command-hint">{{ item.argumentHint }}</span>
      </span>
      <span class="slash-command-meta">
        <span class="slash-command-desc">{{ item.description }}</span>
        <span
          class="slash-command-kind"
          :class="item instanceof SkillSlashCommand ? 'skill' : 'builtin'"
        >
          {{ item instanceof SkillSlashCommand ? "skill" : "builtin" }}
        </span>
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
  max-height: 280px;
  overflow-y: auto;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
  background: var(--bg-elevated, #1e1e20);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.slash-command-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary, #f4f4f5);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.slash-command-item.active,
.slash-command-item:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.08));
}

.slash-command-main {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  flex-shrink: 0;
}

.slash-command-name {
  font-family: var(--font-mono, monospace);
  font-weight: 600;
  color: var(--accent, #60a5fa);
}

.slash-command-hint {
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  color: var(--text-muted, #a1a1aa);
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
  color: var(--text-muted, #a1a1aa);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.slash-command-kind {
  flex-shrink: 0;
  font-size: 10px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 999px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  background: rgba(255, 255, 255, 0.08);
  color: var(--text-muted, #a1a1aa);
}

.slash-command-kind.skill {
  background: rgba(96, 165, 250, 0.14);
  color: var(--accent, #60a5fa);
}
</style>

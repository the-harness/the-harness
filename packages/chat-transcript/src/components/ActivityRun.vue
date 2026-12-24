<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Pane. Adaptation: compact disclosure for consecutive tools and thoughts, inspired by OpenCode's context tool group. -->
<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import type { ActivityItem } from "../types.ts";
import { useAutoScrollTail } from "./useScrollTail.ts";

const props = defineProps<{
  items: readonly ActivityItem[];
  duration?: string;
  streaming?: boolean;
}>();

// A pending committed tool result or an active streaming step indicates the run is still in progress.
const isRunning = computed(
  () =>
    Boolean(props.streaming) ||
    props.items.some((item) => item.kind === "tool" && item.tool.status === "running"),
);

const open = ref(isRunning.value);
const bodyId = useId();
const bodyInnerEl = ref<HTMLElement>();
let userInteracted = false;

const { onScroll: onBodyScroll, reset: resetBodyScroll } = useAutoScrollTail(
  bodyInnerEl,
  () => open.value && isRunning.value,
  [() => props.items.length, open],
);

watch(isRunning, (now, prev) => {
  if (now) {
    userInteracted = false;
    resetBodyScroll();
    open.value = true;
  } else if (prev && !userInteracted) open.value = false;
});

const tools = computed(() => props.items.filter((item) => item.kind === "tool"));
const singleThought = computed(() => {
  const item = props.items[0];
  return props.items.length === 1 && item?.kind === "thinking"
    ? { ...item, duration: item.duration ?? props.duration }
    : undefined;
});
const inlineItem = computed(() => {
  if (singleThought.value) return singleThought.value;
  const item = props.items[0];
  if (props.items.length === 1 && item?.kind === "tool" && item.tool.name === "AgentSwarm") {
    return item;
  }
  return undefined;
});
const summary = computed(() => {
  const toolCount = tools.value.length;
  const toolLabel = `${toolCount} ${toolCount === 1 ? "tool" : "tools"}`;
  const hasThought = props.items.some((item) => item.kind === "thinking");
  const errors = tools.value.filter((item) => item.tool.status === "error").length;
  const action = toolCount
    ? `${hasThought ? "Thought and called" : "Called"} ${toolLabel}`
    : "Thought";
  const elapsed = props.duration ? ` ${toolCount ? "in" : "for"} ${props.duration}` : "";
  const label = isRunning.value
    ? (toolCount ? toolLabel : "Thinking")
    : action + elapsed;
  return [
    label,
    errors ? `${errors} ${errors === 1 ? "error" : "errors"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
});
</script>

<template>
  <div
    v-if="items.length > 0"
    class="activity-run"
    :class="{ open: !inlineItem && open, running: isRunning, single: !!inlineItem }"
    @pointerdown.capture="userInteracted = true"
    @keydown.capture="userInteracted = true"
  >
    <button
      v-if="!inlineItem"
      type="button"
      class="ar-head"
      :aria-expanded="open"
      :aria-controls="bodyId"
      @click="open = !open"
    >
      <span class="ar-sum" :title="summary">{{ summary }}</span>
      <span class="i-codicon-chevron-right ar-car" aria-hidden="true" />
    </button>
    <div
      :id="bodyId"
      class="ar-body"
      :class="{ open: !!inlineItem || open }"
      :inert="!inlineItem && !open"
    >
      <div
        v-if="inlineItem || open"
        ref="bodyInnerEl"
        class="ar-body-inner"
        @scroll.passive="onBodyScroll"
      >
        <template v-for="item in inlineItem ? [inlineItem] : items" :key="`${item.kind}:${item.id}`">
          <slot :item="item" />
        </template>
      </div>
    </div>
  </div>
</template>

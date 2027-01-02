<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: HighlightedLabel
  Adaptation: Display tree matches as text ranges, including in custom label slots.
-->
<script setup lang="ts">
import { computed } from "vue";
import type { TreeMatch } from "./types";

const props = defineProps<{ label: string; matches?: readonly TreeMatch[] }>();
const parts = computed(() => {
  const parts: { text: string; match?: boolean }[] = [];
  let offset = 0;
  for (const { start, end } of props.matches ?? []) {
    if (start > offset) parts.push({ text: props.label.slice(offset, start) });
    parts.push({ text: props.label.slice(start, end), match: true });
    offset = end;
  }
  if (offset < props.label.length) parts.push({ text: props.label.slice(offset) });
  return parts;
});
</script>

<template>
  <span class="vc-tree-label">
    <template v-if="matches?.length">
      <template v-for="(part, index) in parts" :key="index">
        <span v-if="part.match" class="vc-tree-match">{{ part.text }}</span>
        <template v-else>{{ part.text }}</template>
      </template>
    </template>
    <template v-else>{{ label }}</template>
  </span>
</template>

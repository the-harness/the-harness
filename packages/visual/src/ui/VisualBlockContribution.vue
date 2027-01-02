<script setup lang="ts">
import { computed } from "vue";
import VisualCard from "./VisualCard.vue";

const props = defineProps<{
  readonly node?: {
    readonly attrs?: readonly (readonly [string, string])[];
    readonly content?: string;
    readonly loading?: boolean;
  };
  readonly path?: string;
  readonly html?: string;
  readonly loading?: boolean;
}>();

const resolvedPath = computed(
  () => props.path ?? props.node?.attrs?.find(([k]) => k === "path")?.[1],
);
const resolvedHtml = computed(
  () => props.html ?? (props.node?.content?.trim() || undefined),
);
const isLoading = computed(() => Boolean(props.loading || props.node?.loading));
</script>

<template>
  <div v-if="isLoading" class="visual-pending">Rendering visualization...</div>
  <VisualCard v-else-if="resolvedHtml" :inline-html="resolvedHtml" />
  <VisualCard v-else-if="resolvedPath" :path="resolvedPath" />
</template>

<style scoped>
.visual-pending {
  margin: 8px 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface, var(--bg));
  color: var(--muted);
  font-size: 12px;
}
</style>

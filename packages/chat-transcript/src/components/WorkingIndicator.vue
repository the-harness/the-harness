<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    readonly label: string;
    readonly activityKey: string;
    readonly showDot?: boolean;
  }>(),
  { showDot: true },
);

const startedAt = ref(Date.now());
const lastActivityAt = ref(startedAt.value);
const now = ref(startedAt.value);

watch(
  () => props.activityKey,
  () => {
    const t = Date.now();
    lastActivityAt.value = t;
    now.value = t;
  },
);

const timer = setInterval(() => {
  now.value = Date.now();
}, 1000);

onBeforeUnmount(() => {
  clearInterval(timer);
});

const elapsedLabel = computed(() => {
  const seconds = Math.max(0, Math.floor((now.value - startedAt.value) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = String(seconds % 60).padStart(2, "0");
  return `${minutes}m ${rem}s`;
});

const displayLabel = computed(() => {
  const idleSeconds = Math.max(0, Math.floor((now.value - lastActivityAt.value) / 1000));
  if (idleSeconds >= 45) return "Taking longer than usual…";
  if (idleSeconds >= 15 && props.label === "Working…") return "Still working…";
  return props.label;
});
</script>

<template>
  <div class="working-indicator" role="status" aria-live="polite">
    <span v-if="showDot" class="tl-dot running" aria-hidden="true" />
    <span class="wi-label shimmer-text">{{ displayLabel }}</span>
    <span class="wi-sep" aria-hidden="true">·</span>
    <span class="wi-timer">{{ elapsedLabel }}</span>
  </div>
</template>

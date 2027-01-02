<script setup lang="ts">
import { AbortedErrorInfo, type LlmErrorInfo, MaxTokensErrorInfo } from "@harness/llm";
import { computed } from "vue";

const props = defineProps<{
  error: LlmErrorInfo;
}>();

const label = computed(() => {
  if (props.error instanceof AbortedErrorInfo) return "Stopped";
  if (props.error instanceof MaxTokensErrorInfo) return "Stopped at max_tokens";
  return `Failed: ${props.error.message}`;
});
</script>

<template>
  <div class="my-2 flex items-center gap-2 text-[11px] text-[var(--muted)]">
    <span class="h-px flex-1 bg-[var(--border)]" />
    <span class="run-stop-label">{{ label }}</span>
    <span class="h-px flex-1 bg-[var(--border)]" />
  </div>
</template>

<style scoped>
.run-stop-label {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>

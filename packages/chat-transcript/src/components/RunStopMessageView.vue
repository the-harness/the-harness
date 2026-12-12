<script setup lang="ts">
export interface RunStopMessageData {
  readonly error: {
    readonly $variants: readonly string[];
    readonly message?: string;
  };
}

const props = defineProps<{
  message: RunStopMessageData;
}>();

function formatStopLabel(variants: readonly string[]): string {
  const leaf = variants.at(-1) ?? "";
  const name = leaf.slice(leaf.lastIndexOf(":") + 1);
  return name.replace(/^(?:stop|error)-/, "").replace(/-/g, "_") || "stopped";
}
</script>

<template>
  <div class="my-2 flex items-center gap-2 text-[11px] text-[var(--muted)]">
    <span class="h-px flex-1 bg-[var(--border)]" />
    <span class="run-stop-label">
      Run {{ formatStopLabel(props.message.error.$variants) }}
      <template v-if="props.message.error.message"
        >: {{ props.message.error.message }}</template
      >
    </span>
    <span class="h-px flex-1 bg-[var(--border)]" />
  </div>
</template>

<style scoped>
.run-stop-label {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>

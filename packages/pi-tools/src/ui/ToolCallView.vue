<script setup lang="ts">
import { LinesToolView, type ToolCopyHandler } from "@harness/ui-components-tools";

defineProps<{
  tool: {
    name: string;
    status?: "running" | "ok" | "error";
    target?: string;
    output?: string;
  };
  onCopy?: ToolCopyHandler;
}>();
</script>

<template>
  <LinesToolView
    :label="tool.name"
    icon="i-codicon-tools"
    :detail="tool.target"
    :content="tool.output"
    :status="tool.status"
    :on-copy="onCopy"
  >
    <template #trailing>
      <slot name="trailing" />
    </template>
  </LinesToolView>
</template>

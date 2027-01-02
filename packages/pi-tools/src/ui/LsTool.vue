<script setup lang="ts">
import { LinesToolView, type ToolCopyHandler } from "@harness/ui-components-tools";

defineProps<{
  tool: {
    status: "running" | "ok" | "error";
    target?: string;
    output?: string;
  };
  onCopy?: ToolCopyHandler;
}>();
</script>

<template>
  <LinesToolView
    label="List"
    icon="i-codicon-list-flat"
    :detail="tool.target"
    :content="tool.output"
    :status="tool.status"
    :on-copy="onCopy"
  />
</template>

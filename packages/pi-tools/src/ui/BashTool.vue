<script setup lang="ts">
import type { Component } from "vue";
import { BashToolView, type ToolCopyHandler } from "@harness/ui-components-tools";

defineProps<{
  tool: {
    status: "running" | "ok" | "error";
    command?: string;
    output?: string;
    duration?: string;
  };
  codeBlock?: Component<{ code: string; lang?: string; framed?: boolean }>;
  onCopy?: ToolCopyHandler;
}>();
</script>

<template>
  <BashToolView
    label="Bash"
    :command="tool.command"
    :output="tool.output"
    :duration="tool.duration"
    :status="tool.status"
    :code-block="codeBlock"
    :on-copy="onCopy"
  >
    <template #trailing>
      <slot name="trailing" />
    </template>
  </BashToolView>
</template>

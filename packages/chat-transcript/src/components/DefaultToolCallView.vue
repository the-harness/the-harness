<script setup lang="ts">
import { computed } from "vue";
import { extractText, type ToolCallBlock, type ToolResultMessage } from "@harness/llm";
import { LinesToolView, type ToolCopyHandler } from "@harness/ui-components-tools";
import { extractToolTarget } from "../transcript.ts";
import type { ToolCallStatus } from "../types.ts";

const props = defineProps<{
  readonly call: ToolCallBlock;
  readonly result?: ToolResultMessage;
  readonly status?: ToolCallStatus;
  readonly onCopy: ToolCopyHandler;
}>();

const target = computed(() => extractToolTarget(props.call.arguments));
const output = computed(() => (props.result ? extractText(props.result.content) : undefined));
</script>

<template>
  <LinesToolView
    :label="call.name"
    icon="i-codicon-tools"
    :detail="target"
    :content="output"
    :status="status"
    :on-copy="onCopy"
  />
</template>

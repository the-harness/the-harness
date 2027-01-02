<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import type { ToolCopyHandler } from "@harness/ui-components-tools";
import { ChatToolCallSlot } from "../slots.ts";
import { getNestedToolCalls, getToolCallStatus } from "../transcript.ts";
import type { NestedToolCall } from "../types.ts";
import DefaultToolCallView from "./DefaultToolCallView.vue";

defineProps<{
  readonly items: readonly NestedToolCall[];
  readonly sessionId?: SessionId;
  readonly onCopy: ToolCopyHandler;
}>();
</script>

<template>
  <div class="nested-tool-calls">
    <div v-for="child in items" :key="child.call.id" class="nested-tool-node">
      <ChatToolCallSlot
        :call="child.call"
        :result="child.result"
        :status="getToolCallStatus(child.result)"
        :sessionId="sessionId"
      >
        <DefaultToolCallView
          :call="child.call"
          :result="child.result"
          :status="getToolCallStatus(child.result)"
          :on-copy="onCopy"
        />
      </ChatToolCallSlot>
      <NestedToolCalls
        v-if="getNestedToolCalls(child.result).length"
        :items="getNestedToolCalls(child.result)"
        :session-id="sessionId"
        :on-copy="onCopy"
      />
    </div>
  </div>
</template>

<style scoped>
.nested-tool-calls {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-left: 8px;
  padding-left: 10px;
  border-left: 1px solid var(--border);
}

.nested-tool-node {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>

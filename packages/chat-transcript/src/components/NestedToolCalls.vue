<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import { LinesToolView } from "@harness/ui-components-tools";
import { ChatToolCallSlot } from "../slots.ts";
import type { ToolCallItem } from "../types.ts";

defineProps<{
  readonly items: readonly ToolCallItem[];
  readonly sessionId?: SessionId;
  readonly onCopy: (text?: string) => void;
}>();
</script>

<template>
  <div class="nested-tool-calls">
    <div v-for="child in items" :key="child.id" class="nested-tool-node">
      <ChatToolCallSlot :tool="child" :sessionId="sessionId">
        <LinesToolView
          :label="child.name"
          icon="i-codicon-tools"
          :detail="child.target"
          :content="child.output"
          :status="child.status"
          @copy="onCopy"
        />
      </ChatToolCallSlot>
      <NestedToolCalls
        v-if="child.children?.length"
        :items="child.children"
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

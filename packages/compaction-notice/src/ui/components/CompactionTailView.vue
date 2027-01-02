<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Pane. Adaptation: low-key live compaction status row in transcript tail matching tool-call disclosure rows. -->
<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import { ToolDisclosure } from "@harness/ui-components-tools";
import { useScope } from "@harness/ui-di";
import { computed } from "vue";
import { UiCompactionNoticeService } from "../service.ts";

defineProps<{
  readonly sessionId: SessionId;
}>();

const diScope = useScope();
const status = computed(
  () => diScope.getOptional(UiCompactionNoticeService)?.visibleStatus.value,
);

const failedLabel = computed(() => {
  if (!status.value || status.value.state !== "failed") return "";
  return status.value.reason === "manual" ? "Compaction failed" : "Auto-compaction failed";
});
</script>

<template>
  <div v-if="status?.state === 'running'" class="chat-row custom compaction-live-row" role="status">
    <ToolDisclosure
      icon="i-codicon-archive"
      name="Compacting context…"
      status="running"
      :expandable="false"
    />
  </div>
  <div v-else-if="status?.state === 'failed'" class="chat-row custom compaction-live-row" role="alert">
    <ToolDisclosure
      icon="i-codicon-archive"
      :name="failedLabel"
      status="error"
      :expandable="false"
    >
      <span v-if="status.message" class="tl-dim" :title="status.message">
        {{ status.message }}
      </span>
    </ToolDisclosure>
  </div>
  <slot />
</template>

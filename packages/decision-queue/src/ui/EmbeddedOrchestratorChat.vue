<script setup lang="ts">
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import type { SessionId } from "@harness/session-manager/types";
import { ChatPanel } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useOptionalService } from "@harness/ui-di";
import { computed, ref, watch } from "vue";

const props = defineProps<{
  readonly sessionId: SessionId;
}>();

const chatManager = useOptionalService(UiChatManagerService);
const chatPanelRef = ref<{ focus(options?: { atEnd?: boolean }): void } | null>(null);

const transcript = computed(() =>
  chatManager && props.sessionId
    ? chatManager.scope(props.sessionId).getOptional(UiChatTranscriptService)
    : undefined,
);

watch(
  () => props.sessionId,
  (id, _prev, onCleanup) => {
    if (!chatManager || !id) return;
    const release = chatManager.retain(id);
    onCleanup(() => release());
  },
  { immediate: true },
);

watch(
  [() => props.sessionId, transcript],
  ([id, svc]) => {
    if (!id || !svc) return;
    // ChatPanel only auto-loads history when mounted inside a visible Workbench tab.
    void svc.loadHistory();
  },
  { immediate: true },
);

defineExpose({
  focus(options?: { atEnd?: boolean }) {
    chatPanelRef.value?.focus(options);
  },
});
</script>

<template>
  <div class="embedded-orchestrator-chat">
    <ChatPanel ref="chatPanelRef" :key="sessionId" :session-id="sessionId" />
  </div>
</template>

<style scoped>
.embedded-orchestrator-chat {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.embedded-orchestrator-chat :deep(> *) {
  flex: 1 1 auto;
  min-height: 0;
}
</style>

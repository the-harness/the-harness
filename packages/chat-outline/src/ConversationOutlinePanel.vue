<script setup lang="ts">
import { computed, KeepAlive, watch } from "vue";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useOptionalService } from "@harness/ui-di";
import ConversationOutlineView from "./ConversationOutlineView.vue";

const sessions = useOptionalService(UiSessionManagerService);
const drafts = useOptionalService(UiSessionDraftService);
const chatManager = useOptionalService(UiChatManagerService);

const currentSessionId = computed(() => sessions?.activeId.value);
const isDraft = computed(() =>
  currentSessionId.value ? drafts?.isDraft(currentSessionId.value) === true : false,
);
watch(
  currentSessionId,
  (id, _previous, onCleanup) => {
    if (id && chatManager) onCleanup(chatManager.retain(id));
  },
  { immediate: true },
);
</script>

<template>
  <KeepAlive :max="8">
    <ConversationOutlineView
      v-if="chatManager && currentSessionId && !isDraft"
      :key="currentSessionId"
      :session-id="currentSessionId"
    />
    <section v-else class="outline-panel-empty" aria-label="Conversation outline">
      <p class="outline-empty">No turns in this conversation yet.</p>
    </section>
  </KeepAlive>
</template>

<style scoped>
.outline-panel-empty {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--fg);
  font-size: 13px;
}

.outline-empty {
  padding: 8px 12px 10px 20px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
</style>

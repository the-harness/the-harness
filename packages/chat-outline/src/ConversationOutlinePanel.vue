<script setup lang="ts">
import { computed, KeepAlive, watch } from "vue";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useOptionalService } from "@harness/ui-di";
import ConversationOutlineView from "./ConversationOutlineView.vue";

const sessions = useOptionalService(UiSessionManagerService);
const chatManager = useOptionalService(UiChatManagerService);

const currentSession = computed(() => sessions?.current.value);
watch(
  () => currentSession.value?.id,
  (id, _previous, onCleanup) => {
    if (id && chatManager) onCleanup(chatManager.retain(id));
  },
  { immediate: true },
);
</script>

<template>
  <KeepAlive :max="8">
    <ConversationOutlineView
      v-if="chatManager && currentSession && !currentSession.draft"
      :key="currentSession.id"
      :session-id="currentSession.id"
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

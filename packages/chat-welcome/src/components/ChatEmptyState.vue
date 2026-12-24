<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import { ChatEmptyContextSlot } from "../slots.ts";

defineProps<{
  readonly sessionId: SessionId;
}>();
</script>

<template>
  <div class="chat-empty-card">
    <h2 class="chat-empty-title">New session</h2>
    <div class="chat-empty-context">
      <ChatEmptyContextSlot :session-id="sessionId" />
    </div>
  </div>
</template>

<style scoped>
.chat-empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: min(100%, 460px);
  text-align: center;
}

.chat-empty-title {
  margin: 0;
  font-size: 16px;
  font-weight: 400;
  line-height: 1.35;
  letter-spacing: -0.01em;
  color: var(--strong);
}

.chat-empty-context {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  max-width: 100%;
}

.chat-empty-context:empty {
  display: none;
}
</style>

<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import type { ToolCallItem } from "@harness/chat-transcript/ui";
import AgentSwarmCard from "./AgentSwarmCard.vue";
import SingleAgentCard from "./SingleAgentCard.vue";

defineProps<{
  tool: ToolCallItem;
  sessionId?: SessionId;
}>();
</script>

<template>
  <AgentSwarmCard v-if="tool.name === 'AgentSwarm'" :tool="tool" :session-id="sessionId" />
  <SingleAgentCard v-else-if="tool.name === 'Agent'" :tool="tool" :session-id="sessionId" />
  <slot v-else />
</template>

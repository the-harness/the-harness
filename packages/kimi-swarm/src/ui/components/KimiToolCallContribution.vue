<script setup lang="ts">
import type { ToolCallItem } from "@harness/ui-chat-transcript";
import AgentSwarmCard from "./AgentSwarmCard.vue";
import SingleAgentCard from "./SingleAgentCard.vue";

defineProps<{
  tool: ToolCallItem;
  sessionId?: string;
}>();
</script>

<template>
  <AgentSwarmCard v-if="tool.name === 'AgentSwarm'" :tool="tool" :session-id="sessionId" />
  <SingleAgentCard v-else-if="tool.name === 'Agent'" :tool="tool" :session-id="sessionId" />
  <slot v-else />
</template>

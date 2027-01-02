<script setup lang="ts">
import { computed } from "vue";
import type { ToolCallBlock, ToolResultMessage } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { toToolCallItem, type ToolCallStatus } from "@harness/chat-transcript/ui";
import AgentSwarmCard from "./AgentSwarmCard.vue";
import SingleAgentCard from "./SingleAgentCard.vue";

const props = defineProps<{
  readonly call: ToolCallBlock;
  readonly result?: ToolResultMessage;
  readonly status?: ToolCallStatus;
  readonly sessionId?: SessionId;
}>();

const tool = computed(() =>
  toToolCallItem(props.call, props.result, { status: props.status }),
);
</script>

<template>
  <AgentSwarmCard v-if="call.name === 'AgentSwarm'" :tool="tool" :session-id="sessionId" />
  <SingleAgentCard v-else-if="call.name === 'Agent'" :tool="tool" :session-id="sessionId" />
  <slot v-else />
</template>

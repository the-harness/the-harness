<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Pane. Adaptation: one-line disclosure for mail between agents. -->
<script setup lang="ts">
import { extractText, type Message } from "@harness/llm";
import { AgentMailMessage } from "../types.ts";
import { MarkdownView } from "@harness/ui-markdown";
import { computed, ref, useId } from "vue";

const props = defineProps<{ message: Message }>();

const LABELS: Record<string, string> = {
  FINAL_ANSWER: "Final answer from",
  MESSAGE: "Message from",
  NEW_TASK: "Task from",
};

const mail = computed(() => (props.message instanceof AgentMailMessage ? props.message : undefined));
const payload = computed(() => (mail.value ? extractText(mail.value.content) : ""));
const open = ref(false);
const bodyId = useId();
</script>

<template>
  <div v-if="mail" class="agent-mail" :class="{ open }">
    <button type="button" class="agent-mail-head" :aria-expanded="open" :aria-controls="bodyId" @click="open = !open">
      <span class="i-codicon-mail" aria-hidden="true" />
      <span class="agent-mail-title">{{ LABELS[mail.kind] ?? mail.kind }} <code>{{ mail.sender }}</code></span>
      <span class="i-codicon-chevron-right agent-mail-car" aria-hidden="true" />
    </button>
    <div v-if="open" :id="bodyId" class="agent-mail-body">
      <MarkdownView v-if="payload" :text="payload" />
      <span v-else class="agent-mail-empty">No content</span>
    </div>
  </div>
  <slot v-else />
</template>

<style scoped>
.agent-mail {
  margin: 4px 0;
  font-size: 12px;
  color: var(--muted);
}
.agent-mail-head {
  max-width: 100%;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0;
  color: inherit;
  background: none;
  border: 0;
  cursor: pointer;
}
.agent-mail-head:hover {
  color: var(--fg);
}
.agent-mail-title {
  min-width: 0;
  overflow-wrap: anywhere;
}
.agent-mail-head > [aria-hidden="true"] {
  flex-shrink: 0;
}
.agent-mail-car {
  transition: transform 0.1s;
}
.agent-mail.open .agent-mail-car {
  transform: rotate(90deg);
}
.agent-mail-body {
  margin: 4px 0 0 18px;
  padding-left: 8px;
  border-left: 1px solid var(--border);
  color: var(--fg);
}
.agent-mail-empty {
  color: var(--muted);
}
</style>

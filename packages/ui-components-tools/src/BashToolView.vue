<script setup lang="ts">
import { computed, nextTick, ref, watch, type Component } from "vue";
import { IconButton } from "@harness/ui-components-base";
import { useToolCopy, type ToolCopyHandler } from "./copy.ts";
import ToolDisclosure from "./ToolDisclosure.vue";

const props = withDefaults(
  defineProps<{
    label?: string;
    icon?: string;
    lang?: string;
    command?: string;
    output?: string;
    duration?: string;
    status?: "running" | "ok" | "error";
    codeBlock?: Component<{ code: string; lang?: string; framed?: boolean }>;
    onCopy?: ToolCopyHandler;
  }>(),
  {
    label: "Bash",
    icon: "i-codicon-terminal",
    lang: "bash",
    status: "ok",
  },
);

const { copied, copy } = useToolCopy(() => props.command, () => props.onCopy);

const outputEl = ref<HTMLPreElement>();
const followOutput = ref(true);
const frozenOutput = ref<string>();

const displayedOutput = computed(() =>
  followOutput.value || props.status !== "running"
    ? props.output
    : (frozenOutput.value ?? props.output),
);

function isAtBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
}

function onOutputScroll() {
  const el = outputEl.value;
  if (!el) return;
  if (isAtBottom(el)) {
    followOutput.value = true;
    frozenOutput.value = undefined;
  } else if (followOutput.value) {
    followOutput.value = false;
    if (props.status === "running") {
      frozenOutput.value = props.output;
    }
  }
}

watch(
  () => [props.output, props.status, outputEl.value] as const,
  async () => {
    if (!followOutput.value) return;
    await nextTick();
    if (outputEl.value && followOutput.value) {
      outputEl.value.scrollTop = outputEl.value.scrollHeight;
    }
  },
  { flush: "post" },
);
</script>

<template>
  <ToolDisclosure
    :icon="icon"
    :name="label"
    :status="status"
    :expandable="Boolean(command) || output !== undefined"
  >
    <code v-if="command" class="tl-mono">{{ command }}</code>
    <template #trailing>
      <slot name="trailing" />
    </template>
    <template #body>
      <div class="tool-panel">
        <div v-if="command" class="tool-panel-head">
          <component :is="codeBlock" v-if="codeBlock" :code="command" :lang="lang" :framed="false" />
          <code v-else class="tl-mono tool-command">{{ command }}</code>
          <span class="spacer" />
          <IconButton
            :icon="copied ? 'i-codicon-check' : 'i-codicon-copy'"
            :label="copied ? 'Command copied' : 'Copy command'"
            @click.stop="copy(command)"
          />
        </div>
        <pre
          v-if="displayedOutput !== undefined"
          ref="outputEl"
          class="tool-output"
          @scroll.passive="onOutputScroll"
        >{{ displayedOutput || (status === "running" ? "Waiting for output…" : "No output") }}</pre>
      </div>
    </template>
  </ToolDisclosure>
</template>

<style scoped>
.tool-command {
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
</style>

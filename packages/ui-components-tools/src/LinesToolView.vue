<script setup lang="ts">
import { IconButton } from "@harness/ui-components-base";
import { useToolCopy, type ToolCopyHandler } from "./copy.ts";
import ToolDisclosure from "./ToolDisclosure.vue";

const props = withDefaults(
  defineProps<{
    label: string;
    icon?: string;
    detail?: string;
    content?: string;
    status?: "running" | "ok" | "error";
    onCopy?: ToolCopyHandler;
  }>(),
  {
    icon: "i-codicon-search",
    status: "ok",
  },
);

const { copied, copy } = useToolCopy(() => props.content, () => props.onCopy);
</script>

<template>
  <ToolDisclosure :icon="icon" :name="label" :status="status" :expandable="content !== undefined">
    <span v-if="detail" class="tl-dim" :title="detail">{{ detail }}</span>
    <template #trailing>
      <slot name="trailing" />
    </template>
    <template #body>
      <div class="tool-panel">
        <div class="tool-panel-head">
          <span class="tool-panel-path tl-dim">{{ detail }}</span>
          <span class="spacer" />
          <IconButton
            :icon="copied ? 'i-codicon-check' : 'i-codicon-copy'"
            :label="copied ? 'Output copied' : 'Copy output'"
            :disabled="!content"
            @click.stop="copy(content)"
          />
        </div>
        <pre class="tool-output">{{ content || "No output" }}</pre>
      </div>
    </template>
  </ToolDisclosure>
</template>

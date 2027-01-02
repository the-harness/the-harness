<script setup lang="ts">
import type { ContentBlock } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { useOptionalService } from "@harness/ui-di";
import { computed } from "vue";
import { SessionMentionBlock } from "../index.ts";

const props = defineProps<{
  readonly block: ContentBlock;
  readonly sessionId?: SessionId;
}>();

const sessions = useOptionalService(UiSessionManagerService);
const titles = useOptionalService(UiSessionTitleService);

const sessionBlock = computed(() =>
  props.block instanceof SessionMentionBlock ? props.block : null,
);

const displayLabel = computed(() => {
  const block = sessionBlock.value;
  if (!block) return "";
  const exists = sessions?.sessions.value.some((s) => s.id === block.sessionId) ?? false;
  return (exists && titles?.title(block.sessionId)) || block.label;
});

function onClick(event: MouseEvent) {
  if (!event.metaKey && !event.ctrlKey) return;
  event.stopPropagation();
  openSession();
}

function openSession() {
  const block = sessionBlock.value;
  if (!block || !sessions) return;
  sessions.open(block.sessionId);
}
</script>

<template>
  <button
    v-if="sessionBlock"
    type="button"
    class="session-mention-chip"
    :title="`${displayLabel} (double-click or Cmd/Ctrl+click to open)`"
    @click="onClick"
    @dblclick.stop="openSession"
  >
    <span class="i-codicon-comment-discussion session-mention-icon" aria-hidden="true" />
    <span class="session-mention-label">{{ displayLabel }}</span>
  </button>
  <slot v-else />
</template>

<style scoped>
.session-mention-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 240px;
  padding: 0 6px;
  margin: 0 2px;
  border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  font: inherit;
  font-size: 0.92em;
  line-height: 1.4;
  vertical-align: middle;
  cursor: default;
}

.session-mention-icon {
  flex-shrink: 0;
  font-size: 0.95em;
}

.session-mention-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

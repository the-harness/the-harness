<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Pane, IconButton. Adaptation: low-key single-line compaction disclosure matching tool-call rows with lazy summary expansion. -->
<script setup lang="ts">
import type { Message } from "@harness/llm";
import { IconButton, useCopyAction } from "@harness/ui-components-base";
import { ToolDisclosure } from "@harness/ui-components-tools";
import { useOptionalService } from "@harness/ui-di";
import { MarkdownView } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, ref } from "vue";
import { CompactionNoticeMessage } from "../../variants.ts";
import { formatCompactionTokenDetail } from "../format.ts";

const props = defineProps<{
  readonly message: Message;
}>();

const notifications = useOptionalService(UiNotificationService);

const notice = computed(() =>
  props.message instanceof CompactionNoticeMessage ? props.message : undefined,
);

const label = computed(() => {
  if (!notice.value) return "";
  return notice.value.reason === "manual" ? "Compacted context" : "Auto-compacted context";
});

const detail = computed(() =>
  notice.value
    ? formatCompactionTokenDetail(
        notice.value.tokensBefore,
        notice.value.tokensAfter,
        notice.value.durationMs,
      )
    : undefined,
);

const hasOpened = ref(false);
const { copied, copyText } = useCopyAction({
  key: () => notice.value?.summary,
  onError: () => notifications?.error("Clipboard is not available in this browser"),
});

function onToggle(open: boolean) {
  if (open) hasOpened.value = true;
}

function copySummary() {
  const text = notice.value?.summary;
  if (text) void copyText(text);
}
</script>

<template>
  <ToolDisclosure
    v-if="notice"
    icon="i-codicon-archive"
    :name="label"
    status="ok"
    :expandable="Boolean(notice.summary)"
    @toggle="onToggle"
  >
    <span v-if="detail" class="tl-dim" :title="detail">{{ detail }}</span>
    <template #body>
      <div v-if="hasOpened && notice.summary" class="tool-panel compaction-summary-panel">
        <div class="tool-panel-head">
          <span class="tl-dim">Compaction summary</span>
          <span class="compaction-spacer" />
          <IconButton
            :icon="copied ? 'i-codicon-check' : 'i-codicon-copy'"
            :label="copied ? 'Summary copied' : 'Copy summary'"
            @click.stop="copySummary"
          />
        </div>
        <div class="compaction-summary-markdown">
          <MarkdownView :text="notice.summary" />
        </div>
      </div>
    </template>
  </ToolDisclosure>
  <slot v-else />
</template>

<style scoped>
.compaction-spacer {
  flex: 1;
}

.compaction-summary-markdown {
  padding: 8px 10px;
  max-height: 280px;
  overflow: auto;
  font-size: 12px;
  color: var(--muted);
  background: var(--code);
}

.compaction-summary-markdown :deep(.markdown) {
  font-size: 12px;
  color: var(--muted);
}

.compaction-summary-markdown :deep(.markstream-vue) {
  content-visibility: visible;
}
</style>

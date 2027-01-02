<script setup lang="ts">
import {
  extractText,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  type AssistantMessage,
  type ContentBlock,
  type ToolCallId,
  type ToolResultMessage,
} from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton, useCopyAction } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { handleSanitizedCopy, MarkdownView } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, ref } from "vue";
import { ChatBlockSlot, ChatToolCallSlot, ChatTurnActionsSlot } from "../slots.ts";
import { getNestedToolCalls, getToolCallStatus } from "../transcript.ts";
import { ChatDurationField, type ActivityItem } from "../types.ts";
import ActivityRun from "./ActivityRun.vue";
import DefaultToolCallView from "./DefaultToolCallView.vue";
import NestedToolCalls from "./NestedToolCalls.vue";
import ThinkingBlockView from "./ThinkingBlock.vue";

const props = defineProps<{
  message: AssistantMessage;
  steps?: readonly AssistantMessage[];
  toolResults?: ReadonlyMap<ToolCallId, ToolResultMessage>;
  sessionId?: SessionId;
  toolSessionId?: SessionId;
  streaming?: boolean;
}>();

const notifications = useService(UiNotificationService);
const root = ref<HTMLElement>();
const effectiveSteps = computed(() => (props.steps?.length ? props.steps : [props.message]));

type Segment =
  | {
      readonly kind: "activity";
      readonly key: string;
      readonly items: ActivityItem[];
      readonly steps: Set<AssistantMessage>;
    }
  | { readonly kind: "body"; readonly key: string; readonly block: ContentBlock; readonly step: AssistantMessage };

function pushActivity(
  segments: Segment[],
  stepIndex: number,
  item: ActivityItem,
  step: AssistantMessage,
): void {
  const last = segments.at(-1);
  if (last?.kind === "activity") {
    last.items.push(item);
    last.steps.add(step);
  } else {
    segments.push({
      kind: "activity",
      key: `${stepIndex}-a-${segments.length}`,
      items: [item],
      steps: new Set([step]),
    });
  }
}

const segments = computed<Segment[]>(() => {
  const result: Segment[] = [];
  for (const [stepIndex, step] of effectiveSteps.value.entries()) {
    for (const [index, block] of step.content.entries()) {
      if (block instanceof ThinkingBlock) {
        if (block.redacted || !block.thinking) continue;
        pushActivity(result, stepIndex, {
          kind: "thinking",
          id: `${stepIndex}-t-${index}`,
          text: block.thinking,
          block,
        }, step);
      } else if (block instanceof ToolCallBlock) {
        const toolResult = props.toolResults?.get(block.id);
        const isStreaming = Boolean(
          props.streaming && stepIndex === effectiveSteps.value.length - 1,
        );
        pushActivity(result, stepIndex, {
          kind: "tool",
          id: block.id,
          block,
          result: toolResult,
          status: getToolCallStatus(toolResult, isStreaming),
        }, step);
      } else if (!(block instanceof TextBlock && !block.text)) {
        result.push({ kind: "body", key: `${stepIndex}-b-${index}`, block, step });
      }
    }
  }
  return result;
});

const lastActivityKey = computed(() => {
  const activitySegs = segments.value.filter((seg) => seg.kind === "activity");
  return activitySegs.at(-1)?.key;
});

const fullText = computed(() =>
  effectiveSteps.value.map((step) => extractText(step.content)).filter(Boolean).join("\n\n"),
);

function formatStepsDuration(steps: Iterable<AssistantMessage>): string | undefined {
  let total = 0;
  let count = 0;
  for (const step of steps) {
    const ms = step.meta.get(ChatDurationField);
    if (ms === undefined) return undefined;
    total += ms;
    count++;
  }
  return count > 0 ? `${Math.max(1, Math.round(total / 1000))}s` : undefined;
}

const duration = computed(() => formatStepsDuration(effectiveSteps.value));

function segmentDuration(seg: Extract<Segment, { kind: "activity" }>): string | undefined {
  if (seg.key === lastActivityKey.value) return duration.value;
  return formatStepsDuration(seg.steps);
}

const { copied, copyText: copyResponse } = useCopyAction({
  key: () => [props.message.id, fullText.value],
  onError: () => notifications.error("Clipboard is not available in this browser"),
});

function copyText() {
  void copyResponse(fullText.value);
}

async function copyToolOutput(text?: string): Promise<boolean> {
  if (text === undefined) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    notifications.error("Clipboard is not available in this browser");
    return false;
  }
}
</script>

<template>
  <div ref="root" class="a-msg" @copy="handleSanitizedCopy($event, root)">
    <template v-for="(seg, segIndex) in segments" :key="seg.key">
      <ActivityRun
        v-if="seg.kind === 'activity'"
        :items="seg.items"
        :duration="segmentDuration(seg)"
        :streaming="Boolean(streaming && segIndex === segments.length - 1)"
      >
        <template #default="{ item }">
          <ChatBlockSlot
            v-if="item.block"
            :block="item.block"
            :message="message"
          >
            <ThinkingBlockView
              v-if="item.block instanceof ThinkingBlock"
              :text="item.block.thinking"
              :duration="item.kind === 'thinking' ? item.duration : undefined"
              :streaming="Boolean(streaming && segIndex === segments.length - 1 && item.id === seg.items.at(-1)?.id)"
            />
            <template v-else-if="item.kind === 'tool'">
              <ChatToolCallSlot
                :call="item.block"
                :result="item.result"
                :status="item.status"
                :sessionId="toolSessionId ?? sessionId"
              >
                <DefaultToolCallView
                  :call="item.block"
                  :result="item.result"
                  :status="item.status"
                  :on-copy="copyToolOutput"
                />
              </ChatToolCallSlot>
              <NestedToolCalls
                v-if="getNestedToolCalls(item.result).length"
                :items="getNestedToolCalls(item.result)"
                :session-id="toolSessionId ?? sessionId"
                :on-copy="copyToolOutput"
              />
            </template>
          </ChatBlockSlot>
        </template>
      </ActivityRun>
      <ChatBlockSlot
        v-else
        :block="seg.block"
        :message="seg.step"
      >
        <div v-if="seg.block instanceof TextBlock" class="a-prose">
          <MarkdownView
            :text="seg.block.text"
            :streaming="Boolean(streaming && segIndex === segments.length - 1)"
          />
        </div>
      </ChatBlockSlot>
    </template>
    <div v-if="!streaming" class="a-msg-ft">
      <ChatTurnActionsSlot :message="message" :session-id="sessionId">
        <IconButton
          v-if="fullText"
          :icon="copied ? 'i-codicon-check' : 'i-codicon-copy'"
          :label="copied ? 'Response copied' : 'Copy response'"
          @click="copyText"
        />
        <span v-if="fullText" class="sr-only" role="status">{{ copied ? "Response copied" : "" }}</span>
      </ChatTurnActionsSlot>
    </div>
  </div>
</template>

<style scoped>
.a-msg-ft {
  display: flex;
  align-items: center;
  gap: 4px;
}

.a-msg-ft:empty {
  display: none;
}
</style>

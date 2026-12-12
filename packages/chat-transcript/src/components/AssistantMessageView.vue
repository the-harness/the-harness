<script setup lang="ts">
import {
  extractText,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  type AssistantMessage,
  type ContentBlock,
  type ToolResultMessage,
} from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton } from "@harness/ui-components-base";
import { LinesToolView } from "@harness/ui-components-tools";
import { useService } from "@harness/ui-di";
import { handleSanitizedCopy, MarkdownView } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import { ChatBlockSlot, ChatToolCallSlot, ChatTurnActionsSlot } from "../slots.ts";
import { toToolCallItem } from "../transcript.ts";
import { ChatDurationField, type ActivityItem, type NestedToolCallEntry } from "../types.ts";
import ActivityRun from "./ActivityRun.vue";
import NestedToolCalls from "./NestedToolCalls.vue";
import ThinkingBlockView from "./ThinkingBlock.vue";

const props = defineProps<{
  message: AssistantMessage;
  steps?: readonly AssistantMessage[];
  toolResults?: ReadonlyMap<string, ToolResultMessage>;
  liveOutputs?: ReadonlyMap<string, string>;
  liveNested?: ReadonlyMap<string, readonly NestedToolCallEntry[]>;
  streaming?: boolean;
  active?: boolean;
  sessionId?: SessionId;
  toolSessionId?: SessionId;
}>();

const notifications = useService(UiNotificationService);
const root = ref<HTMLElement>();
const effectiveSteps = computed(() => (props.steps?.length ? props.steps : [props.message]));

type Segment =
  | { readonly kind: "activity"; readonly key: string; readonly items: ActivityItem[] }
  | { readonly kind: "body"; readonly key: string; readonly block: ContentBlock; readonly step: AssistantMessage };

function pushActivity(segments: Segment[], stepIndex: number, item: ActivityItem): void {
  const last = segments.at(-1);
  if (last?.kind === "activity") {
    last.items.push(item);
  } else {
    segments.push({ kind: "activity", key: `${stepIndex}-a-${segments.length}`, items: [item] });
  }
}

const segments = computed<Segment[]>(() => {
  const result: Segment[] = [];
  for (const [stepIndex, step] of effectiveSteps.value.entries()) {
    const stepStreaming = Boolean(props.streaming && step === props.message);
    for (const [index, block] of step.content.entries()) {
      if (block instanceof ThinkingBlock) {
        if (block.redacted || !block.thinking) continue;
        pushActivity(result, stepIndex, {
          kind: "thinking",
          id: `${stepIndex}-t-${index}`,
          text: block.thinking,
          block,
          streaming: stepStreaming && index === step.content.length - 1 ? true : undefined,
        });
      } else if (block instanceof ToolCallBlock) {
        pushActivity(result, stepIndex, {
          kind: "tool",
          id: block.id,
          block,
          tool: toToolCallItem(
            block,
            props.toolResults?.get(block.id),
            props.liveOutputs?.get(block.id),
            props.active,
            props.liveNested,
            props.liveOutputs,
          ),
        });
      } else if (!(block instanceof TextBlock && !block.text)) {
        result.push({ kind: "body", key: `${stepIndex}-b-${index}`, block, step });
      }
    }
  }
  return result;
});

const singleActivityKey = computed(() => {
  const activitySegs = segments.value.filter((seg) => seg.kind === "activity");
  return activitySegs.length === 1 ? activitySegs[0]!.key : undefined;
});

const fullText = computed(() =>
  effectiveSteps.value.map((step) => extractText(step.content)).filter(Boolean).join("\n\n"),
);

const duration = computed(() => {
  let total = 0;
  for (const step of effectiveSteps.value) {
    const ms = step.meta.get(ChatDurationField);
    if (ms === undefined) return undefined;
    total += ms;
  }
  return `${Math.max(1, Math.round(total / 1000))}s`;
});

type ResponseCopy = { readonly id: string; readonly text: string };
const copiedResponse = shallowRef<ResponseCopy>();
const copied = computed(() => copiedResponse.value !== undefined && isDisplayed(copiedResponse.value));
let latestCopy: ResponseCopy | undefined;
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
onScopeDispose(() => {
  latestCopy = undefined;
  clearTimeout(copiedTimer);
});

function isDisplayed(response: ResponseCopy): boolean {
  return props.message.id === response.id && fullText.value === response.text;
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    notifications.error("Clipboard is not available in this browser");
    return false;
  }
}

async function copyText() {
  const attempt = { id: props.message.id, text: fullText.value };
  latestCopy = attempt;
  const isCurrent = () => latestCopy === attempt && isDisplayed(attempt);
  try {
    await navigator.clipboard.writeText(attempt.text);
  } catch {
    if (isCurrent()) notifications.error("Clipboard is not available in this browser");
    return;
  }
  if (!isCurrent()) return;
  copiedResponse.value = attempt;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copiedResponse.value = undefined;
  }, 1500);
}

async function copyToolOutput(text?: string) {
  if (text && (await writeClipboard(text))) {
    notifications.success("Copied to clipboard");
  }
}
</script>

<template>
  <div ref="root" class="a-msg" @copy="handleSanitizedCopy($event, root)">
    <div
      v-if="streaming && !fullText.trim() && segments.length === 0"
      class="thinking-placeholder"
      role="status"
    >
      Thinking…
    </div>
    <template v-for="(seg, segIndex) in segments" :key="seg.key">
      <ActivityRun
        v-if="seg.kind === 'activity'"
        :items="seg.items"
        :streaming="streaming && segIndex === segments.length - 1"
        :duration="seg.key === singleActivityKey ? duration : undefined"
      >
        <template #default="{ item }">
          <ChatBlockSlot
            v-if="item.block"
            :block="item.block"
            :message="message"
            :streaming="item.kind === 'thinking' ? item.streaming : undefined"
          >
            <ThinkingBlockView
              v-if="item.block instanceof ThinkingBlock"
              :text="item.block.thinking"
              :duration="item.kind === 'thinking' ? item.duration : undefined"
              :streaming="item.kind === 'thinking' ? item.streaming : undefined"
            />
            <template v-else-if="item.kind === 'tool'">
              <ChatToolCallSlot :tool="item.tool" :sessionId="toolSessionId ?? sessionId">
                <LinesToolView
                  :label="item.tool.name"
                  icon="i-codicon-tools"
                  :detail="item.tool.target"
                  :content="item.tool.output"
                  :status="item.tool.status"
                  @copy="copyToolOutput"
                />
              </ChatToolCallSlot>
              <NestedToolCalls
                v-if="item.tool.children?.length"
                :items="item.tool.children"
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
        :streaming="streaming && seg.step === message && segIndex === segments.length - 1"
      >
        <div v-if="seg.block instanceof TextBlock" class="a-prose">
          <MarkdownView
            :text="seg.block.text"
            :streaming="streaming && seg.step === message && segIndex === segments.length - 1"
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

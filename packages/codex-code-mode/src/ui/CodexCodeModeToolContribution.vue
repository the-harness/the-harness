<script setup lang="ts">
import { computed } from "vue";
import type { ToolCallItem } from "@harness/chat-transcript/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiToolCallService } from "@harness/tool-call/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { IconButton } from "@harness/ui-components-base";
import { BashToolView, LinesToolView } from "@harness/ui-components-tools";
import { useOptionalService, useService } from "@harness/ui-di";
import { MarkdownCodeBlock } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { CODE_MODE_EXEC_TOOL_NAME, CODE_MODE_WAIT_TOOL_NAME, parseExecSource } from "../pragma.ts";
import { TOOL_SEARCH_TOOL_NAME } from "../search.ts";

const props = defineProps<{ readonly tool: ToolCallItem; readonly sessionId?: SessionId }>();

const chatManager = useOptionalService(UiChatManagerService);
const notifications = useService(UiNotificationService);

const canRelease = computed(() =>
  Boolean(
    props.sessionId &&
      props.tool.status === "running" &&
      chatManager?.scope(props.sessionId).get(UiToolCallService).releasableCallIds.value.includes(props.tool.id),
  ),
);

function releaseTool() {
  if (!props.sessionId || !chatManager) return;
  void chatManager.scope(props.sessionId).get(UiToolCallService).release(props.tool.id);
}

async function copyText(text?: string) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    notifications.success("Copied to clipboard");
  } catch {
    notifications.error("Clipboard is not available in this browser");
  }
}

function getRecordArgs(args: unknown): Record<string, unknown> | undefined {
  return args && typeof args === "object" && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : undefined;
}

const execParsed = computed(() => {
  if (props.tool.name !== CODE_MODE_EXEC_TOOL_NAME) return undefined;
  const args = props.tool.arguments;
  const raw =
    typeof args === "string"
      ? args
      : typeof getRecordArgs(args)?.input === "string"
        ? (getRecordArgs(args)!.input as string)
        : undefined;
  if (raw === undefined) return undefined;
  try {
    return parseExecSource(raw);
  } catch {
    return { code: raw };
  }
});

const execDuration = computed(() => {
  const yieldMs = execParsed.value?.yieldTimeMs;
  return yieldMs !== undefined ? `yield ${yieldMs}ms` : undefined;
});

const waitDetail = computed(() => {
  if (props.tool.name !== CODE_MODE_WAIT_TOOL_NAME) return undefined;
  const record = getRecordArgs(props.tool.arguments);
  const cellId = typeof record?.cell_id === "string" ? record.cell_id : props.tool.target;
  if (!cellId) return undefined;
  return record?.terminate === true ? `${cellId} (terminate)` : cellId;
});

const searchQuery = computed(() => {
  if (props.tool.name !== TOOL_SEARCH_TOOL_NAME) return undefined;
  const record = getRecordArgs(props.tool.arguments);
  return typeof record?.query === "string" ? record.query : props.tool.target;
});

const searchOutput = computed(() => {
  if (props.tool.name !== TOOL_SEARCH_TOOL_NAME || props.tool.output === undefined) return undefined;
  try {
    const parsed = JSON.parse(props.tool.output) as {
      tools?: Array<{ name?: string; description?: string }>;
    };
    if (!Array.isArray(parsed?.tools)) return props.tool.output;
    if (parsed.tools.length === 0) return "No matching tools";
    return parsed.tools
      .map((entry) => {
        const name = entry.name ?? "unknown";
        const firstLine = entry.description?.split("\n")[0]?.trim();
        return firstLine ? `${name} — ${firstLine}` : name;
      })
      .join("\n");
  } catch {
    return props.tool.output;
  }
});
</script>

<template>
  <BashToolView
    v-if="tool.name === CODE_MODE_EXEC_TOOL_NAME"
    label="Code Mode"
    icon="i-codicon-code"
    lang="javascript"
    :command="execParsed?.code"
    :output="tool.output"
    :duration="execDuration"
    :status="tool.status"
    :code-block="MarkdownCodeBlock"
    @copy="copyText"
  >
    <template #trailing>
      <IconButton
        v-if="canRelease"
        class="tl-release-btn"
        icon="i-codicon-debug-continue-small"
        label="Move to background (Ctrl+B)"
        @click.stop="releaseTool"
      />
    </template>
  </BashToolView>
  <LinesToolView
    v-else-if="tool.name === CODE_MODE_WAIT_TOOL_NAME"
    label="Wait"
    icon="i-codicon-watch"
    :detail="waitDetail"
    :content="tool.output"
    :status="tool.status"
    @copy="copyText"
  />
  <LinesToolView
    v-else-if="tool.name === TOOL_SEARCH_TOOL_NAME"
    label="Tool Search"
    icon="i-codicon-search"
    :detail="searchQuery"
    :content="searchOutput"
    :status="tool.status"
    @copy="copyText"
  />
  <slot v-else />
</template>

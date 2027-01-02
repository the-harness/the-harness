<script setup lang="ts">
import { computed } from "vue";
import { resolveToolPath, ToolExecutionTargetField } from "@harness/executor-manager/tool-target";
import {
  FsError,
  FsNotFoundError,
  FsOfflineError,
  FsPermissionError,
  FsService,
  FsUnsupportedError,
} from "@harness/fs";
import { UiToolCallService } from "@harness/tool-call/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { toToolCallItem, type ToolCallStatus } from "@harness/chat-transcript/ui";
import type { ToolCallBlock, ToolResultMessage } from "@harness/llm";
import { IconButton } from "@harness/ui-components-base";
import { LinesToolView } from "@harness/ui-components-tools";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiEditorService, openFileEditorTab } from "@harness/ui-editor";
import { MarkdownCodeBlock } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import type { SessionId } from "@harness/session-manager/types";
import { UiTabsService } from "@harness/ui-tabs";
import {
  BashTool,
  EditTool,
  FindTool,
  GrepTool,
  LsTool,
  ReadTool,
  ToolCallView,
  WriteTool,
} from "./index.ts";

const props = defineProps<{
  readonly call: ToolCallBlock;
  readonly result?: ToolResultMessage;
  readonly status?: ToolCallStatus;
  readonly sessionId?: SessionId;
}>();

const tool = computed(() =>
  toToolCallItem(props.call, props.result, { status: props.status }),
);

const tabs = useOptionalService(UiTabsService);
const editor = useOptionalService(UiEditorService);
const fs = useOptionalService(FsService);
const chatManager = useOptionalService(UiChatManagerService);
const notifications = useService(UiNotificationService);

const executionTarget = computed(() => tool.value.meta?.get(ToolExecutionTargetField));
const effectiveName = computed(() => executionTarget.value?.toolName ?? tool.value.name);
const bashTool = computed(() =>
  tool.value.command !== undefined
    ? tool.value
    : { ...tool.value, command: tool.value.target },
);

const canRelease = computed(() =>
  Boolean(
    props.sessionId &&
      tool.value.status === "running" &&
      chatManager?.scope(props.sessionId).get(UiToolCallService).releasableCallIds.value.includes(tool.value.id),
  ),
);

function releaseTool() {
  if (!props.sessionId || !chatManager) return;
  void chatManager.scope(props.sessionId).get(UiToolCallService).release(tool.value.id);
}

function formatOpenError(displayPath: string, error: unknown): string {
  if (error instanceof FsError) {
    const { reason } = error;
    if (reason instanceof FsOfflineError) {
      return reason.notFound
        ? `Cannot open ${displayPath}: target was not found`
        : `Cannot open ${displayPath}: target is offline`;
    }
    if (reason instanceof FsUnsupportedError) {
      return `Cannot open ${displayPath}: target does not support file access`;
    }
    if (reason instanceof FsNotFoundError) {
      return `Cannot open ${displayPath}: file not found`;
    }
    if (reason instanceof FsPermissionError) {
      return `Cannot open ${displayPath}: permission denied`;
    }
    return `Cannot open ${displayPath}: ${error.message}`;
  }
  return `Cannot open ${displayPath}: ${error instanceof Error ? error.message : String(error)}`;
}

async function openFile(rawPath?: string) {
  if (!tabs || !editor) return;
  const target = executionTarget.value;
  if (!target) {
    notifications.error(
      rawPath
        ? `Cannot open ${rawPath}: tool call history did not record the source target`
        : "Cannot open file: tool call history did not record the source target",
    );
    return;
  }
  const stripped = rawPath?.startsWith("@") ? rawPath.slice(1) : rawPath;
  const resolved = stripped ? resolveToolPath(stripped, target.cwd) : undefined;
  if (!resolved) {
    notifications.error(
      rawPath
        ? `Cannot open ${rawPath}: path cannot be resolved relative to the tool working directory`
        : "Cannot open file: path cannot be resolved relative to the tool working directory",
    );
    return;
  }
  const displayPath = resolved.display ?? resolved.key;
  if (fs) {
    try {
      const caps = await fs.capabilities(resolved);
      if (!caps.read) {
        notifications.error(`Cannot open ${displayPath}: target is offline or does not support file access`);
        return;
      }
    } catch (error) {
      notifications.error(formatOpenError(displayPath, error));
      return;
    }
  }
  try {
    await openFileEditorTab(tabs, editor, { path: resolved, preview: true });
  } catch (error) {
    notifications.error(formatOpenError(displayPath, error));
  }
}

async function copyText(text?: string): Promise<boolean> {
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
  <ReadTool
    v-if="effectiveName === 'read'"
    :tool="tool"
    :code-block="MarkdownCodeBlock"
    @open-file="openFile"
    @copy="copyText"
  />
  <EditTool
    v-else-if="effectiveName === 'edit'"
    :tool="tool"
    :code-block="MarkdownCodeBlock"
    @open-file="openFile"
    @copy="copyText"
  />
  <WriteTool
    v-else-if="effectiveName === 'write'"
    :tool="tool"
    :code-block="MarkdownCodeBlock"
    @open-file="openFile"
    @copy="copyText"
  />
  <BashTool
    v-else-if="effectiveName === 'bash'"
    :tool="bashTool"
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
  </BashTool>
  <GrepTool v-else-if="effectiveName === 'grep'" :tool="tool" @copy="copyText" />
  <FindTool v-else-if="effectiveName === 'find'" :tool="tool" @copy="copyText" />
  <LsTool v-else-if="effectiveName === 'ls'" :tool="tool" @copy="copyText" />
  <LinesToolView
    v-else-if="effectiveName === 'request_user_input' || effectiveName === 'request_user_input_async'"
    label="Ask User"
    icon="i-codicon-question"
    :status="tool.status"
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
  </LinesToolView>
  <slot v-else>
    <ToolCallView :tool="tool" @copy="copyText">
      <template #trailing>
        <IconButton
          v-if="canRelease"
          class="tl-release-btn"
          icon="i-codicon-debug-continue-small"
          label="Move to background (Ctrl+B)"
          @click.stop="releaseTool"
        />
      </template>
    </ToolCallView>
  </slot>
</template>

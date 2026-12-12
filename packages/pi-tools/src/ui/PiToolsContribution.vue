<script setup lang="ts">
import { computed } from "vue";
import { UiToolCallService } from "@harness/tool-call/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import type { ToolCallItem } from "@harness/chat-transcript/ui";
import { IconButton } from "@harness/ui-components-base";
import { LinesToolView } from "@harness/ui-components-tools";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiEditorService, openFileEditorTab } from "@harness/ui-editor";
import { MarkdownCodeBlock } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService, type SessionId } from "@harness/ui-sessions";
import { UiTabsService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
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

const props = defineProps<{ readonly tool: ToolCallItem; readonly sessionId?: SessionId }>();

const tabs = useOptionalService(UiTabsService);
const editor = useOptionalService(UiEditorService);
const chatManager = useOptionalService(UiChatManagerService);
const workspace = useService(UiWorkspaceService);
const sessions = useService(UiSessionsService);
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

function openFile(path?: string) {
  if (!path || !tabs || !editor) return;
  const session = sessions.sessions.value.find((item) => item.id === props.sessionId);
  const roots = session ? workspace.getWorkspace(session.workspaceId)?.folders ?? [] : [];
  const root = path.startsWith("/")
    ? roots.find((item) => path.startsWith(item.endsWith("/") ? item : `${item}/`))
    : roots[0];
  if (!root) {
    notifications.error(`${path} is outside the workspace`);
    return;
  }
  const relativePath = path.startsWith("/") ? path.slice(root.length).replace(/^\/+/, "") : path;
  void openFileEditorTab(tabs, editor, {
    root,
    relativePath,
    preview: true,
  });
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
</script>

<template>
  <ReadTool
    v-if="tool.name === 'read'"
    :tool="tool"
    :code-block="MarkdownCodeBlock"
    @open-file="openFile"
    @copy="copyText"
  />
  <EditTool
    v-else-if="tool.name === 'edit'"
    :tool="tool"
    :code-block="MarkdownCodeBlock"
    @open-file="openFile"
    @copy="copyText"
  />
  <WriteTool
    v-else-if="tool.name === 'write'"
    :tool="tool"
    :code-block="MarkdownCodeBlock"
    @open-file="openFile"
    @copy="copyText"
  />
  <BashTool
    v-else-if="tool.name === 'bash'"
    :tool="tool"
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
  <GrepTool v-else-if="tool.name === 'grep'" :tool="tool" @copy="copyText" />
  <FindTool v-else-if="tool.name === 'find'" :tool="tool" @copy="copyText" />
  <LsTool v-else-if="tool.name === 'ls'" :tool="tool" @copy="copyText" />
  <LinesToolView
    v-else-if="tool.name === 'request_user_input' || tool.name === 'request_user_input_async'"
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

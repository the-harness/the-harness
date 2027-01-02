<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Toolbar, ActionBar, Pane, InputBox, Button. Adaptation: Kimi Code TUI AgentActivityViewer adapted as an interactive VS Code editor tab with live transcript and follow-up messaging. -->
<script setup lang="ts">
import { MarkdownView } from "@harness/ui-markdown";
import { AssistantMessage, Message, ToolResultMessage, UserMessage, type ToolCallId } from "@harness/llm";
import {
  ActivityRun,
  AssistantMessageView,
  groupTranscriptMessages,
  UserMessageView,
  type ActivityItem,
  type TranscriptEntry,
} from "@harness/chat-transcript/ui";
import { IconButton, useCopyAction } from "@harness/ui-components-base";
import { LinesToolView } from "@harness/ui-components-tools";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { TabContext } from "@harness/ui-tabs";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { UiKimiSwarmService } from "../service.ts";
import { SubagentInspectorTabDescriptor } from "../tabs/SubagentInspectorTab.ts";
import { useElapsedClock } from "../elapsedClock.ts";

const tab = useService(TabContext).tab;
const descriptor = tab.descriptor as SubagentInspectorTabDescriptor;
const uiSwarm = useService(UiKimiSwarmService);
const notifications = useOptionalService(UiNotificationService);

const session = computed(() => uiSwarm.forSession(descriptor.sessionId));
const snapshot = computed(() => session.value?.agents.value[descriptor.agentId]);

const rawMessages = ref<Message[]>([]);
const loading = ref(false);
let refreshPending = false;
const promptOpen = ref(false);
const promptId = useId();
const followTail = ref(true);
const draft = ref("");
const draftInput = ref<HTMLInputElement>();
const sending = ref(false);
const scrollContainer = ref<HTMLElement | undefined>();

const isRunning = computed(() => {
  const p = snapshot.value?.phase;
  return p === "running" || p === "spawning" || p === "queued";
});
const now = useElapsedClock(isRunning);

const transcript = computed<TranscriptEntry[]>(() => groupTranscriptMessages(rawMessages.value));
const toolResults = computed(() => {
  const results = new Map<ToolCallId, ToolResultMessage>();
  for (const message of rawMessages.value) {
    if (message instanceof ToolResultMessage) results.set(message.toolCallId, message);
  }
  return results;
});

const liveActivityItems = computed<ActivityItem[]>(() => {
  const s = snapshot.value;
  if (!s || !isRunning.value) return [];
  const items: ActivityItem[] = [];
  if (s.latestThinkingTail) {
    items.push({
      kind: "thinking",
      id: "live-thinking",
      text: s.latestThinkingTail,
      streaming: true,
    });
  }
  for (const t of s.ongoingToolCalls) {
    items.push({
      kind: "tool",
      id: `live-tool-${t.id}`,
      tool: {
        id: t.id,
        name: t.name,
        target: t.target,
        output: t.outputTail,
        status: "running",
      },
    });
  }
  return items;
});

async function refreshMessages() {
  if (!session.value) return;
  if (loading.value) {
    refreshPending = true;
    return;
  }
  loading.value = true;
  try {
    const page = await session.value.loadSubagentMessages(descriptor.agentId, { limit: 100 });
    rawMessages.value = page.entries.map((entry) => Message.deserialize(entry.message));
    if (followTail.value) {
      await nextTick();
      scrollToBottom();
    }
  } catch (error) {
    notifications?.notify(error instanceof Error ? error.message : "Failed to load subagent messages");
  } finally {
    loading.value = false;
    if (refreshPending) {
      refreshPending = false;
      void refreshMessages();
    }
  }
}

function scrollToBottom() {
  if (!scrollContainer.value) return;
  scrollContainer.value.scrollTop = scrollContainer.value.scrollHeight;
}

function onScroll() {
  const el = scrollContainer.value;
  if (!el) return;
  followTail.value = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
}

let pollTimer: ReturnType<typeof setInterval> | undefined;
watch(
  isRunning,
  (running) => {
    if (running) {
      if (pollTimer === undefined) {
        pollTimer = setInterval(() => {
          void refreshMessages();
        }, 1200);
      }
    } else if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
      void refreshMessages();
    }
  },
  { immediate: true },
);

watch(
  () => snapshot.value?.toolCount,
  () => {
    void refreshMessages();
  },
);

onMounted(() => {
  void refreshMessages();
});

onBeforeUnmount(() => {
  if (pollTimer !== undefined) clearInterval(pollTimer);
});

async function stopAgent() {
  try {
    if (!await session.value?.stopSubagent(descriptor.agentId)) throw new Error("Failed to stop subagent");
    await refreshMessages();
  } catch (error) {
    notifications?.notify(error instanceof Error ? error.message : "Failed to stop subagent");
  }
}

async function detachAgent() {
  try {
    if (!await session.value?.detachForeground({ agentId: descriptor.agentId })) {
      throw new Error("Failed to move subagent to background");
    }
  } catch (error) {
    notifications?.notify(error instanceof Error ? error.message : "Failed to move subagent to background");
  }
}

const { copied: copiedAgentId, copyText: copyIdToClipboard } = useCopyAction({
  key: () => descriptor.agentId,
  onError: () => notifications?.notify("Clipboard is unavailable"),
});

function copyAgentId() {
  void copyIdToClipboard(descriptor.agentId);
}

async function copyToolOutput(text?: string): Promise<boolean> {
  if (text === undefined) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    notifications?.notify("Clipboard is unavailable");
    return false;
  }
}

async function sendFollowUp() {
  const text = draft.value.trim();
  if (!text || sending.value || !session.value) return;
  sending.value = true;
  try {
    if (!await session.value.sendSubagentMessage(descriptor.agentId, text)) {
      throw new Error("Failed to send message");
    }
    draft.value = "";
    await refreshMessages();
  } catch (error) {
    notifications?.notify(error instanceof Error ? error.message : "Failed to send message");
  } finally {
    sending.value = false;
    await nextTick();
    if (document.activeElement === document.body) draftInput.value?.focus();
  }
}

const elapsedLabel = computed(() => {
  const s = snapshot.value;
  if (!s) return "";
  const end = s.endedAt ?? now.value;
  const sec = Math.max(1, Math.round((end - s.startedAt) / 1000));
  return `${String(sec)}s`;
});
</script>

<template>
  <div class="subagent-inspector">
    <header class="si-toolbar">
      <div class="si-meta">
        <span class="si-badge" :title="snapshot?.profileName">{{ snapshot?.profileName ?? "subagent" }}</span>
        <span class="si-title" :title="snapshot?.description ?? descriptor.defaultTitle">{{ snapshot?.description ?? descriptor.defaultTitle }}</span>
        <button
          type="button"
          class="si-id-chip"
          :title="copiedAgentId ? 'Copied' : 'Copy agent_id'"
          :aria-label="copiedAgentId ? 'agent_id copied' : 'Copy agent_id'"
          @click="copyAgentId"
        >
          <span>{{ descriptor.agentId }}</span>
          <span :class="copiedAgentId ? 'i-codicon-check' : 'i-codicon-copy'" aria-hidden="true" />
        </button>
        <span v-if="snapshot?.model" class="si-chip">{{ snapshot.model }}</span>
        <span class="si-status" :class="`st-${snapshot?.phase ?? 'unavailable'}`">
          {{ snapshot?.phase ?? "unavailable" }}
        </span>
        <span v-if="elapsedLabel" class="si-chip">{{ elapsedLabel }}</span>
        <span v-if="snapshot?.usage" class="si-chip">
          {{ snapshot.usage.input }} in · {{ snapshot.usage.output }} out
        </span>
      </div>
      <div class="si-actions">
        <IconButton
          v-if="isRunning && !snapshot?.detached"
          icon="i-codicon-export"
          label="Move to background"
          @click="detachAgent"
        />
        <IconButton
          v-if="isRunning"
          icon="i-codicon-debug-stop"
          label="Stop subagent"
          @click="stopAgent"
        />
        <IconButton
          icon="i-codicon-refresh"
          label="Refresh"
          @click="refreshMessages"
        />
      </div>
    </header>

    <section v-if="snapshot?.prompt" class="si-prompt-pane">
      <button type="button" class="si-prompt-head" :aria-expanded="promptOpen" :aria-controls="promptId" @click="promptOpen = !promptOpen">
        <span class="i-codicon-chevron-right si-car" :class="{ open: promptOpen }" />
        <span>Task Prompt</span>
        <span v-if="!promptOpen" class="si-prompt-preview">{{ snapshot.prompt }}</span>
      </button>
      <div v-if="promptOpen" :id="promptId" class="si-prompt-body">
        <pre>{{ snapshot.prompt }}</pre>
      </div>
    </section>

    <div ref="scrollContainer" class="si-scroll" @scroll="onScroll">
      <div v-if="transcript.length === 0 && !isRunning" class="si-empty">
        {{ loading ? "Loading subagent history…" : "No transcript messages recorded yet." }}
      </div>

      <template v-for="entry in transcript" :key="entry.id">
        <UserMessageView v-if="entry.message instanceof UserMessage" :message="entry.message" />
        <AssistantMessageView
          v-else-if="entry.message instanceof AssistantMessage"
          :message="entry.message"
          :steps="entry.steps"
          :tool-results="toolResults"
          :tool-session-id="descriptor.sessionId"
        />
      </template>

      <div v-if="isRunning" class="si-live">
        <ActivityRun v-if="liveActivityItems.length > 0" :items="liveActivityItems" :streaming="true">
          <template #default="{ item }">
            <LinesToolView
              v-if="item.kind === 'tool'"
              :label="item.tool.name"
              :detail="item.tool.target"
              :status="item.tool.status"
              :content="item.tool.output"
              @copy="copyToolOutput"
            />
          </template>
        </ActivityRun>
        <div v-if="snapshot?.latestTextTail" class="a-prose si-live-text">
          <MarkdownView :text="snapshot.latestTextTail" :streaming="true" />
        </div>
      </div>

      <div v-if="snapshot?.error" class="si-error-box">
        {{ snapshot.error }}
      </div>
    </div>

    <footer class="si-composer">
      <input
        ref="draftInput"
        v-model="draft"
        type="text"
        class="si-input"
        placeholder="Send a follow-up or steer message to this subagent…"
        :disabled="sending"
        @keydown.enter="if (!$event.isComposing) { $event.preventDefault(); sendFollowUp(); }"
      />
      <button
        type="button"
        class="si-send-btn"
        :disabled="!draft.trim() || sending"
        @click="sendFollowUp"
      >
        <span class="i-codicon-send" />
        <span>Send</span>
      </button>
    </footer>
  </div>
</template>

<style scoped>
.subagent-inspector {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg);
  color: var(--fg);
}

.si-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--control-border);
  background: var(--surface);
  flex-shrink: 0;
}

.si-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
}

.si-badge {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 6px;
  border-radius: 2px;
  border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  background: var(--menu-selection);
  color: var(--accent);
  font-weight: 600;
  font-size: 11px;
}

.si-title {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: var(--strong);
}

.si-id-chip,
.si-chip {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 11px;
  color: var(--muted);
  background: var(--raised);
  border: 1px solid var(--control-border);
  border-radius: 2px;
  padding: 1px 5px;
}

.si-id-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.si-id-chip:hover {
  color: var(--fg);
  background: var(--hover);
}

.si-status {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
}

.st-running,
.st-spawning,
.st-queued {
  color: var(--accent);
}

.st-completed {
  color: var(--green);
}

.st-unavailable {
  color: var(--muted);
}

.st-failed {
  color: var(--red);
}

.st-cancelled,
.st-backgrounded {
  color: var(--modified);
}

.si-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.si-prompt-pane {
  border-bottom: 1px solid var(--control-border);
  background: var(--surface);
  flex-shrink: 0;
}

.si-prompt-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 12px;
  border: none;
  background: transparent;
  color: var(--fg);
  font-size: 11.5px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.si-prompt-head:hover {
  background: var(--hover);
}

.si-car {
  transition: transform 120ms ease;
}

.si-car.open {
  transform: rotate(90deg);
}

.si-prompt-preview {
  flex: 1;
  min-width: 0;
  font-weight: 400;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.si-prompt-body {
  max-height: 180px;
  overflow: auto;
  padding: 6px 12px 10px 28px;
}

.si-prompt-body pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 11.5px;
  color: var(--muted);
}

.si-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.si-empty {
  color: var(--muted);
  font-size: 12px;
  padding: 16px 0;
}

.si-live {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.si-error-box {
  padding: 8px 10px;
  border-radius: 3px;
  border: 1px solid var(--error-border);
  background: var(--error-bg);
  color: var(--error-fg);
  font-size: 12px;
  white-space: pre-wrap;
}

.si-composer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--control-border);
  background: var(--surface);
  flex-shrink: 0;
}

.si-input {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--control-border);
  border-radius: 2px;
  background: var(--input);
  color: var(--fg);
  font-size: 12px;
}

.si-input:focus {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
  border-color: var(--selection-border);
}

.si-send-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: 2px;
  background: var(--button);
  color: var(--quick-input-focus-fg);
  font-size: 12px;
  cursor: pointer;
}

.si-send-btn:hover:not(:disabled) {
  background: var(--button-hover);
}

.si-send-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>

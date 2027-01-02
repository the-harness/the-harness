<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Pane, IconButton. Adaptation: Kimi Code TUI SingleSubagentView card with 2-line rolling preview, background detach action, and click-to-inspect editor tab. -->
<script setup lang="ts">
import type { KimiSubagentSnapshot } from "@harness/kimi-subagent/types";
import type { SessionId } from "@harness/session-manager/types";
import type { ToolCallItem } from "@harness/chat-transcript/ui";
import { useOptionalService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, ref } from "vue";
import { UiKimiSwarmService, UiKimiSwarmSessionService } from "../service.ts";
import { useElapsedClock } from "../elapsedClock.ts";

const props = defineProps<{
  tool: ToolCallItem;
  sessionId?: SessionId;
}>();

const uiSwarm = useOptionalService(UiKimiSwarmService);
const directSession = useOptionalService(UiKimiSwarmSessionService);
const notifications = useOptionalService(UiNotificationService);
const detaching = ref(false);

const session = computed(
  () => directSession ?? (props.sessionId ? uiSwarm?.forSession(props.sessionId) : undefined),
);

const parsedArgs = computed(() => {
  if (!props.tool.args) return {};
  try {
    const args: unknown = JSON.parse(props.tool.args);
    return args !== null && typeof args === "object" && !Array.isArray(args)
      ? args as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
});

const agent = computed<KimiSubagentSnapshot | undefined>(() => {
  const agents = session.value?.agents.value;
  if (!agents) return undefined;
  return Object.values(agents).find((a) => a.parentToolCallId === props.tool.id);
});

const agentLabel = computed(() => {
  const raw =
    agent.value?.profileName ??
    (typeof parsedArgs.value["subagent_type"] === "string"
      ? parsedArgs.value["subagent_type"]
      : "coder");
  const title = raw
    .split(/[-_]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join(" ");
  return `${title} Agent`;
});

const description = computed(
  () =>
    agent.value?.description ??
    (typeof parsedArgs.value["description"] === "string"
      ? parsedArgs.value["description"]
      : props.tool.target ?? ""),
);

const isRunning = computed(() => {
  const p = agent.value?.phase;
  return p === undefined
    ? props.tool.status === "running"
    : p === "running" || p === "spawning" || p === "queued";
});
const now = useElapsedClock(isRunning);

const phaseText = computed(() => {
  if (agent.value?.detached && isRunning.value) return "Backgrounded";
  switch (agent.value?.phase) {
    case "queued":
      return "Queued";
    case "spawning":
      return "Starting";
    case "running":
      return "Running";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "backgrounded":
      return "Backgrounded";
    default:
      return props.tool.status === "ok"
        ? "Completed"
        : props.tool.status === "error"
          ? "Failed"
          : "Running";
  }
});

const metaSummary = computed(() => {
  const parts: string[] = [];
  if (agent.value?.model) {
    parts.push(
      agent.value.thinkingEffort
        ? `${agent.value.model} · ${agent.value.thinkingEffort}`
        : agent.value.model,
    );
  }
  const toolCount = agent.value?.toolCount ?? 0;
  if (toolCount > 0) parts.push(`${String(toolCount)} ${toolCount === 1 ? "tool" : "tools"}`);
  if (agent.value?.startedAt) {
    const end = agent.value.endedAt ?? now.value;
    const sec = Math.max(1, Math.round((end - agent.value.startedAt) / 1000));
    parts.push(`${String(sec)}s`);
  }
  if (agent.value?.usage) {
    const total = agent.value.usage.input + agent.value.usage.output;
    if (total > 0) parts.push(`${total >= 1000 ? `${(total / 1000).toFixed(1)}k` : String(total)} tok`);
  }
  return parts.join(" · ");
});

const toolSummary = computed(() => {
  const a = agent.value;
  if (!a) return undefined;
  const ongoing = a.ongoingToolCalls.at(-1);
  if (ongoing) {
    return {
      text: `${String(a.toolCount)} tools · Using ${ongoing.name}${ongoing.target ? ` (${ongoing.target})` : ""}`,
      statusIcon: "i-codicon-loading sa-spin",
    };
  }
  const lastDone = a.finishedToolCalls.at(-1);
  if (lastDone) {
    return {
      text: `${String(a.toolCount)} tools · Used ${lastDone.name}${lastDone.target ? ` (${lastDone.target})` : ""}`,
      statusIcon: lastDone.status === "error" ? "i-codicon-error sa-err" : "i-codicon-check sa-ok",
    };
  }
  return undefined;
});

const previewLines = computed(() => {
  const a = agent.value;
  const raw = isRunning.value
    ? a?.latestToolOutputTail || a?.latestTextTail || a?.latestThinkingTail || ""
    : a?.error || a?.resultText || props.tool.output || "";
  return raw
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
    .slice(-2);
});

const canDetach = computed(
  () => isRunning.value && agent.value !== undefined && !agent.value.detached,
);

function inspect() {
  if (!agent.value || !session.value) return;
  uiSwarm?.openInspector(session.value.sessionId, agent.value.agentId, description.value || agentLabel.value);
}

async function detach() {
  if (detaching.value) return;
  detaching.value = true;
  try {
    if (!await session.value?.detachForeground({ toolCallId: props.tool.id })) {
      throw new Error("Failed to move subagent to background");
    }
  } catch (error) {
    notifications?.notify(error instanceof Error ? error.message : "Failed to move subagent to background");
  } finally {
    detaching.value = false;
  }
}
</script>

<template>
  <div class="single-agent-card" :class="{ running: isRunning, error: phaseText === 'Failed', done: phaseText === 'Completed' }">
    <div class="sa-head">
      <button type="button" class="sa-title-btn" :disabled="!agent" @click="inspect">
        <span v-if="isRunning" class="i-codicon-loading sa-spin" aria-hidden="true" />
        <span v-else-if="phaseText === 'Completed'" class="i-codicon-pass-filled sa-ok" aria-hidden="true" />
        <span v-else-if="phaseText === 'Failed'" class="i-codicon-error sa-err" aria-hidden="true" />
        <span v-else class="i-codicon-watch sa-bg" aria-hidden="true" />
        <span class="sa-name" :title="agentLabel">{{ agentLabel }}</span>
        <span class="sa-phase">{{ phaseText }}</span>
        <span v-if="description" class="sa-desc">({{ description }})</span>
      </button>
      <span class="sa-meta" :title="metaSummary">{{ metaSummary }}</span>
      <span class="sa-actions">
        <button
          v-if="canDetach"
          type="button"
          class="sa-btn"
          title="Move to background (Ctrl+B)"
          :disabled="detaching"
          :aria-busy="detaching"
          @click.stop="detach"
        >
          <span :class="detaching ? 'i-codicon-loading sa-spin' : 'i-codicon-export'" />
          <span>Background</span>
        </button>
        <button
          v-if="agent"
          type="button"
          class="sa-btn"
          title="Open subagent inspector"
          @click.stop="inspect"
        >
          <span class="i-codicon-go-to-file" />
        </button>
      </span>
    </div>

    <div v-if="toolSummary || previewLines.length > 0" class="sa-body">
      <div v-if="toolSummary" class="sa-tool-line">
        <span class="i-codicon-tools sa-tool-icon" aria-hidden="true" />
        <span>{{ toolSummary.text }}</span>
        <span :class="toolSummary.statusIcon" aria-hidden="true" />
      </div>
      <div v-if="previewLines.length > 0" class="sa-gutter">
        <div v-for="(line, i) in previewLines" :key="i" class="sa-line">
          {{ line }}
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.single-agent-card {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  margin: 3px 0;
  border-radius: 3px;
  border: 1px solid var(--control-border);
  background: var(--surface);
  font-size: 12px;
  overflow: hidden;
}

.sa-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 26px;
  padding: 3px 8px;
  background: var(--raised);
  border-bottom: 1px solid var(--border);
}

.sa-title-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
  border: none;
  background: transparent;
  padding: 0;
  color: var(--fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.sa-title-btn:disabled {
  cursor: default;
}

.sa-title-btn:not(:disabled):hover .sa-name {
  text-decoration: underline;
}

.sa-spin {
  color: var(--accent);
  flex-shrink: 0;
  animation: sa-spin 1s linear infinite;
}

.sa-ok {
  color: var(--green);
  flex-shrink: 0;
}

.sa-err {
  color: var(--red);
  flex-shrink: 0;
}

.sa-bg {
  color: var(--muted);
  flex-shrink: 0;
}

.sa-name {
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.done .sa-name,
.done .sa-phase {
  color: var(--green);
}

.error .sa-name,
.error .sa-phase {
  color: var(--red);
}

.sa-phase {
  flex-shrink: 0;
  color: var(--muted);
}

.sa-desc {
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  user-select: text;
  -webkit-user-select: text;
}

.sa-meta {
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
  min-width: 0;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
}

@container (max-width: 420px) {
  .sa-head {
    flex-wrap: wrap;
    gap: 4px 8px;
  }

  .sa-title-btn {
    flex-basis: 100%;
  }

  .sa-meta {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: none;
  }

  .sa-actions {
    margin-left: auto;
  }
}

.sa-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.sa-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 5px;
  border: 1px solid var(--control-border);
  border-radius: 2px;
  background: var(--surface);
  color: var(--fg);
  font-size: 11px;
  cursor: pointer;
}

.sa-btn:hover:not(:disabled) {
  background: var(--hover);
}
.sa-btn:disabled {
  cursor: wait;
  opacity: 0.65;
}

.sa-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px 6px 24px;
}

.sa-tool-line {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sa-tool-line > :nth-child(2) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sa-tool-line > :last-child {
  flex-shrink: 0;
}

.sa-tool-icon {
  font-size: 11px;
  flex-shrink: 0;
  color: var(--subtle);
}

.sa-gutter {
  border-left: 2px solid var(--control-border);
  padding-left: 8px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  user-select: text;
  -webkit-user-select: text;
}

.sa-line {
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.error .sa-line {
  color: var(--red);
}

@keyframes sa-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>

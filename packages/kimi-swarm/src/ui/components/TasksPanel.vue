<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: List, SplitView, Toolbar, ActionBar. Adaptation: Kimi Code TUI TasksBrowserApp adapted as a VS Code bottom panel. -->
<script setup lang="ts">
import type { KimiTaskSummary } from "@harness/kimi-subagent/types";
import { IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { computed, ref } from "vue";
import { UiKimiSwarmService } from "../service.ts";

const uiSwarm = useService(UiKimiSwarmService);
const filterMode = ref<"all" | "active">("all");
const selectedId = ref<string | undefined>();

const session = computed(() => uiSwarm.currentSession.value);
const tasks = computed<readonly KimiTaskSummary[]>(() => {
  const list = session.value?.tasks.value ?? [];
  return filterMode.value === "active"
    ? list.filter((t) => t.status === "running")
    : list;
});

const selectedTask = computed(() => {
  if (tasks.value.length === 0) return undefined;
  return tasks.value.find((t) => t.taskId === selectedId.value) ?? tasks.value[0];
});

function formatDuration(t: KimiTaskSummary): string {
  const end = t.endedAt ?? Date.now();
  const sec = Math.max(1, Math.round((end - t.startedAt) / 1000));
  return `${String(sec)}s`;
}

function stopTask(task: KimiTaskSummary) {
  void session.value?.stopTask(task.taskId);
}

function openInspector(task: KimiTaskSummary) {
  if (!task.agentId || !session.value) return;
  uiSwarm.openInspector(session.value.sessionId, task.agentId, task.description);
}
</script>

<template>
  <div class="kimi-tasks-panel">
    <div class="kt-toolbar">
      <div class="kt-filters">
        <button
          type="button"
          class="kt-tab"
          :class="{ active: filterMode === 'all' }"
          @click="filterMode = 'all'"
        >
          All ({{ session?.tasks.value.length ?? 0 }})
        </button>
        <button
          type="button"
          class="kt-tab"
          :class="{ active: filterMode === 'active' }"
          @click="filterMode = 'active'"
        >
          Active ({{ session?.tasks.value.filter((t) => t.status === 'running').length ?? 0 }})
        </button>
      </div>
      <div v-if="session?.swarmMode.value.active" class="kt-modes">
        <span v-if="session?.swarmMode.value.active" class="kt-mode-pill">swarm</span>
      </div>
    </div>

    <div v-if="tasks.length === 0" class="kt-empty">
      No background or active tasks in this session.
    </div>

    <div v-else class="kt-split">
      <div class="kt-list" role="listbox">
        <button
          v-for="task in tasks"
          :key="task.taskId"
          type="button"
          class="kt-row"
          :class="{ selected: selectedTask?.taskId === task.taskId }"
          @click="selectedId = task.taskId"
        >
          <span
            class="kt-icon"
            :class="task.kind === 'agent' ? 'i-codicon-hubot' : 'i-codicon-terminal'"
            aria-hidden="true"
          />
          <span class="kt-row-main">
            <span class="kt-row-title">{{ task.description }}</span>
            <span class="kt-row-sub">
              <span class="kt-id">{{ task.taskId }}</span>
              <span>· {{ task.status }}</span>
              <span>· {{ formatDuration(task) }}</span>
              <span v-if="task.model">· {{ task.model }}</span>
            </span>
          </span>
          <span class="kt-row-acts" @click.stop>
            <IconButton
              v-if="task.kind === 'agent' && task.agentId"
              icon="i-codicon-go-to-file"
              label="Open inspector"
              @click="openInspector(task)"
            />
            <IconButton
              v-if="task.status === 'running'"
              icon="i-codicon-debug-stop"
              label="Stop task"
              @click="stopTask(task)"
            />
          </span>
        </button>
      </div>

      <div v-if="selectedTask" class="kt-detail">
        <div class="kt-detail-head">
          <div class="kt-detail-title">{{ selectedTask.description }}</div>
          <div class="kt-detail-meta">
            <span>id: {{ selectedTask.taskId }}</span>
            <span>kind: {{ selectedTask.kind }}</span>
            <span>status: {{ selectedTask.status }}</span>
            <span v-if="selectedTask.agentId">agent_id: {{ selectedTask.agentId }}</span>
            <span v-if="selectedTask.pid">pid: {{ selectedTask.pid }}</span>
          </div>
        </div>
        <pre class="kt-output">{{ selectedTask.outputPreview || "(no output captured yet)" }}</pre>
      </div>
    </div>
  </div>
</template>

<style scoped>
.kimi-tasks-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg);
  font-size: 12px;
  color: var(--fg);
}

.kt-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 28px;
  padding: 0 8px;
  border-bottom: 1px solid var(--control-border);
  background: var(--surface);
  flex-shrink: 0;
}

.kt-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 100%;
}

.kt-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 100%;
  border: none;
  background: transparent;
  color: var(--muted);
  padding: 0 6px;
  border-radius: 0;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  cursor: pointer;
}

.kt-tab:hover {
  color: var(--fg);
}

.kt-tab.active {
  color: var(--strong);
}

.kt-tab.active::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: var(--panel-active-border);
}

.kt-modes {
  display: flex;
  gap: 6px;
}

.kt-mode-pill {
  padding: 1px 6px;
  border-radius: 2px;
  border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  background: var(--menu-selection);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
}

.kt-empty {
  padding: 14px 12px;
  color: var(--muted);
}

.kt-split {
  display: grid;
  grid-template-columns: minmax(220px, 42%) 1fr;
  flex: 1;
  min-height: 0;
}

.kt-list {
  overflow: auto;
  border-right: 1px solid var(--control-border);
  background: var(--surface);
}

.kt-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 22px;
  padding: 4px 8px;
  border: none;
  border-bottom: 1px solid var(--border);
  background: transparent;
  color: var(--fg);
  text-align: left;
  cursor: pointer;
}

.kt-row:hover {
  background: var(--hover);
}

.kt-row.selected {
  background: var(--active-selection);
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
  color: var(--strong);
}

.kt-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.kt-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.kt-row-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kt-row-sub {
  display: flex;
  gap: 4px;
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
}

.kt-id {
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
}

.kt-row-acts {
  display: inline-flex;
  gap: 2px;
  flex-shrink: 0;
}

.kt-detail {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--bg);
}

.kt-detail-head {
  padding: 8px 12px;
  background: var(--surface);
  border-bottom: 1px solid var(--control-border);
}

.kt-detail-title {
  font-weight: 600;
  color: var(--strong);
  margin-bottom: 3px;
}

.kt-detail-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 11px;
  color: var(--muted);
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
}

.kt-output {
  flex: 1;
  margin: 0;
  padding: 10px 12px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 11.5px;
  color: var(--fg);
}
</style>

<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: ProgressBar, Pane, List, IconButton. Adaptation: Kimi Code AgentSwarm multi-agent grid and segmented progress bar expressed with native HTML controls and VS Code Classic workbench tokens. -->
<script setup lang="ts">
import type { SwarmMemberPhase, SwarmMemberSnapshot, SwarmRunSnapshot } from "../../types.ts";
import type { SessionId } from "@harness/session-manager/types";
import type { ToolCallItem } from "@harness/chat-transcript/ui";
import { useOptionalService } from "@harness/ui-di";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  AgentSwarmProgressEstimator,
  buildBrailleCells,
  extractPartialSwarmArgs,
  parseAgentSwarmXmlSnapshot,
} from "../estimator.ts";
import { UiKimiSwarmService, UiKimiSwarmSessionService } from "../service.ts";

const props = defineProps<{
  tool: ToolCallItem;
  sessionId?: SessionId;
}>();

const uiSwarm = useOptionalService(UiKimiSwarmService);
const directSession = useOptionalService(UiKimiSwarmSessionService);
const estimator = new AgentSwarmProgressEstimator();
const nowMs = ref(Date.now());

const session = computed(
  () => directSession ?? (props.sessionId ? uiSwarm?.forSession(props.sessionId) : undefined),
);

const liveRun = computed<SwarmRunSnapshot | undefined>(
  () => session.value?.swarmRuns.value[props.tool.id],
);

const partialArgs = computed(() => extractPartialSwarmArgs(props.tool.args));

const xmlFallbackRun = computed<SwarmRunSnapshot | undefined>(() => {
  if (liveRun.value || !props.tool.output) return undefined;
  return parseAgentSwarmXmlSnapshot(
    props.tool.id,
    partialArgs.value.description ?? props.tool.title ?? "Swarm",
    props.tool.output,
  );
});

const effectiveRun = computed<SwarmRunSnapshot | undefined>(() => {
  if (liveRun.value) return liveRun.value;
  if (xmlFallbackRun.value) return xmlFallbackRun.value;
  const items = partialArgs.value.items;
  if (props.tool.status !== "running" && items.length === 0) return undefined;
  const fallbackPhase: SwarmMemberPhase =
    props.tool.status === "error"
      ? "failed"
      : props.tool.status === "ok"
        ? "completed"
        : "pending";
  const members: SwarmMemberSnapshot[] = items.map((item, idx) => ({
    index: idx + 1,
    key: `${props.tool.id}:${String(idx + 1)}`,
    kind: "spawn",
    profileName: partialArgs.value.subagentType ?? "coder",
    item,
    prompt: "",
    phase: fallbackPhase,
    ticks: 0,
  }));
  return {
    toolCallId: props.tool.id,
    description: partialArgs.value.description ?? "",
    subagentType: partialArgs.value.subagentType ?? "coder",
    inputComplete: props.tool.status !== "running",
    members,
    failed: props.tool.status === "error",
    aborted: false,
    startedAt: 0,
  };
});

const members = computed(() => effectiveRun.value?.members ?? []);

const isActive = computed(() => {
  if (props.tool.status === "running") return true;
  return members.value.some(
    (m) => m.phase === "pending" || m.phase === "queued" || m.phase === "suspended" || m.phase === "running",
  );
});

const compactMode = computed(() => members.value.length > 32);

const barWidth = computed(() => (compactMode.value ? 6 : 8));

let frameTimer: ReturnType<typeof setInterval> | undefined;
function syncAnimationTimer() {
  if (isActive.value) {
    if (frameTimer === undefined) {
      frameTimer = setInterval(() => {
        nowMs.value = Date.now();
        if (effectiveRun.value) {
          estimator.syncSnapshot(effectiveRun.value.members, nowMs.value);
        }
      }, 80);
    }
  } else if (frameTimer !== undefined) {
    clearInterval(frameTimer);
    frameTimer = undefined;
  }
}

watch(
  [isActive, members],
  () => {
    nowMs.value = Date.now();
    if (effectiveRun.value) {
      estimator.syncSnapshot(effectiveRun.value.members, nowMs.value);
    }
    syncAnimationTimer();
  },
  { immediate: true, deep: true },
);

onBeforeUnmount(() => {
  if (frameTimer !== undefined) clearInterval(frameTimer);
});

const headerDescription = computed(
  () => effectiveRun.value?.description || partialArgs.value.description || "",
);

const headerModel = computed(() => {
  const run = effectiveRun.value;
  if (!run?.model) return "";
  return run.thinkingEffort ? `${run.model} · ${run.thinkingEffort}` : run.model;
});

const idPadWidth = computed(() => Math.max(3, String(Math.max(1, members.value.length)).length));

function formatMemberId(index: number): string {
  return String(index).padStart(idPadWidth.value, "0");
}

function memberBraille(member: SwarmMemberSnapshot) {
  if (member.phase === "pending") return [];
  const ticks = estimator.estimateDisplayTicks(
    member.key,
    member.phase,
    barWidth.value * 6,
    nowMs.value,
  );
  const phaseElapsed =
    member.endedAt !== undefined ? Math.max(0, nowMs.value - member.endedAt) : 0;
  return buildBrailleCells(ticks, member.phase, barWidth.value, phaseElapsed);
}

function memberIconClass(phase: SwarmMemberPhase): string {
  switch (phase) {
    case "running":
      return "i-codicon-loading swarm-spin";
    case "completed":
      return "i-codicon-pass-filled";
    case "failed":
      return "i-codicon-error";
    case "cancelled":
      return "i-codicon-circle-slash";
    case "suspended":
      return "i-codicon-warning";
    case "queued":
    case "pending":
      return "i-codicon-watch";
  }
}

function memberLabel(member: SwarmMemberSnapshot): string {
  if (member.phase === "pending") return member.item ?? "Pending…";
  if (member.phase === "queued") return "Queued…";
  if (member.phase === "suspended") return "Rate limited…";
  if (member.phase === "completed") return member.completedText ?? "Done";
  if (member.phase === "failed") return member.failureText ?? "Failed";
  if (member.phase === "cancelled") return "Cancelled.";
  return member.latestText ?? member.item ?? "Working…";
}

function memberTitle(member: SwarmMemberSnapshot): string {
  const task = member.item ? ` · ${member.item}` : "";
  return `${formatMemberId(member.index)}${task}\n${member.phase}: ${memberLabel(member)}`;
}

function memberPhaseClass(phase: SwarmMemberPhase): string {
  return `phase-${phase}`;
}

type TotalStatus = "working" | "completed" | "suspended" | "failed" | "aborted";

const totalStatus = computed<TotalStatus>(() => {
  const run = effectiveRun.value;
  if (run?.aborted) return "aborted";
  if (run?.failed) return "failed";
  const list = members.value;
  const active = list.some(
    (m) => m.phase === "pending" || m.phase === "queued" || m.phase === "suspended" || m.phase === "running",
  );
  if (!active && list.length > 0) {
    if (list.some((m) => m.phase === "cancelled")) return "aborted";
    if (list.some((m) => m.phase === "completed")) return "completed";
    return "failed";
  }
  if (list.length === 0 && props.tool.status !== "running") {
    return props.tool.status === "error" ? "failed" : "completed";
  }
  if (list.some((m) => m.phase === "suspended") && !list.some((m) => m.phase === "running")) {
    return "suspended";
  }
  return "working";
});

const statusLabel = computed(() => {
  const run = effectiveRun.value;
  if (totalStatus.value === "working" && run && !run.inputComplete) {
    return partialArgs.value.promptTemplate && partialArgs.value.items.length === 0
      ? "Prompting…"
      : "Orchestrating…";
  }
  switch (totalStatus.value) {
    case "completed":
      return "Completed.";
    case "failed":
      return "Failed.";
    case "aborted":
      return "Aborted.";
    case "suspended":
      return "Rate limited…";
    default:
      return "Working…";
  }
});

const completedCount = computed(
  () => members.value.filter((m) => m.phase === "completed").length,
);

const progressSegments = computed(() => {
  const total = members.value.length;
  if (total === 0) return [];
  const counts = {
    completed: 0,
    working: 0,
    suspended: 0,
    queued: 0,
    cancelled: 0,
    failed: 0,
  };
  for (const m of members.value) {
    if (m.phase === "completed") counts.completed += 1;
    else if (m.phase === "running") counts.working += 1;
    else if (m.phase === "suspended") counts.suspended += 1;
    else if (m.phase === "queued" || m.phase === "pending") counts.queued += 1;
    else if (m.phase === "cancelled") counts.cancelled += 1;
    else if (m.phase === "failed") counts.failed += 1;
  }
  const entries = [
    { key: "completed", count: counts.completed },
    { key: "working", count: counts.working },
    { key: "suspended", count: counts.suspended },
    { key: "queued", count: counts.queued },
    { key: "cancelled", count: counts.cancelled },
    { key: "failed", count: counts.failed },
  ] as const;
  return entries
    .filter((e) => e.count > 0)
    .map((e) => ({
      key: e.key,
      count: e.count,
      pct: (e.count / total) * 100,
    }));
});

function openMember(member: SwarmMemberSnapshot) {
  if (!member.agentId || !session.value) return;
  uiSwarm?.openInspector(
    session.value.sessionId,
    member.agentId,
    `${formatMemberId(member.index)} · ${member.item ?? member.profileName}`,
  );
}
</script>

<template>
  <div class="swarm-card" :class="[`status-${totalStatus}`]">
    <div class="swarm-header">
      <div class="swarm-header-main">
        <span
          class="swarm-head-icon"
          :class="
            totalStatus === 'working'
              ? 'i-codicon-hubot active'
              : totalStatus === 'completed'
                ? 'i-codicon-pass-filled ok'
                : totalStatus === 'failed'
                  ? 'i-codicon-error err'
                  : 'i-codicon-warning warn'
          "
          aria-hidden="true"
        />
        <span class="swarm-title">Agent Swarm</span>
        <span v-if="headerDescription" class="swarm-desc" :title="headerDescription">
          {{ headerDescription }}
        </span>
      </div>
      <span v-if="headerModel" class="swarm-model" :title="headerModel">{{ headerModel }}</span>
    </div>

    <div
      v-if="members.length > 0"
      class="swarm-grid"
      :class="{ compact: compactMode }"
      role="group"
      aria-label="Swarm members"
    >
      <button
        v-for="member in members"
        :key="member.key"
        type="button"
        class="swarm-cell"
        :class="[memberPhaseClass(member.phase), { clickable: !!member.agentId }]"
        :disabled="!member.agentId"
        :title="memberTitle(member)"
        :aria-label="memberTitle(member)"
        @click="openMember(member)"
      >
        <span class="cell-icon-slot" aria-hidden="true">
          <span class="cell-icon" :class="memberIconClass(member.phase)" />
        </span>
        <span class="cell-id">{{ formatMemberId(member.index) }}</span>
        <span class="cell-dots" :class="{ empty: member.phase === 'pending' }" aria-hidden="true">
          <span
            v-for="(seg, idx) in memberBraille(member)"
            :key="idx"
            class="cell-braille"
            :class="{ filled: seg.filled }"
          >{{ seg.char }}</span>
        </span>
        <span v-if="!compactMode" class="cell-label">{{ memberLabel(member) }}</span>
      </button>
    </div>

    <div v-else-if="partialArgs.promptTemplate" class="swarm-prompt-preview">
      {{ partialArgs.promptTemplate }}
    </div>

    <div v-if="tool.status === 'error' && tool.output && (!effectiveRun?.members.length || (!liveRun && !xmlFallbackRun))" class="swarm-error">
      {{ tool.output }}
    </div>

    <div class="swarm-footer">
      <span class="swarm-status">
        <span
          class="swarm-status-icon"
          :class="
            totalStatus === 'working'
              ? 'i-codicon-loading swarm-spin'
              : totalStatus === 'completed'
                ? 'i-codicon-pass-filled ok'
                : totalStatus === 'failed'
                  ? 'i-codicon-error err'
                  : totalStatus === 'aborted'
                    ? 'i-codicon-circle-slash warn'
                    : 'i-codicon-warning warn'
          "
          aria-hidden="true"
        />
        <span class="swarm-status-text">{{ statusLabel }}</span>
        <span v-if="members.length > 0" class="swarm-status-count">
          {{ completedCount }}/{{ members.length }}
        </span>
      </span>
      <div
        v-if="progressSegments.length > 0"
        class="swarm-pip-bar"
        role="progressbar"
        :aria-valuenow="completedCount"
        :aria-valuemax="members.length"
      >
        <span
          v-for="seg in progressSegments"
          :key="seg.key"
          class="pip-seg"
          :class="`seg-${seg.key}`"
          :style="{ width: `${seg.pct}%` }"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.swarm-card {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  margin: 4px 0;
  border-radius: 3px;
  border: 1px solid var(--control-border);
  background: var(--surface);
  color: var(--fg);
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
}

.swarm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 26px;
  padding: 3px 8px;
  background: var(--raised);
  border-bottom: 1px solid var(--border);
}

.swarm-header-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.swarm-head-icon {
  font-size: 13px;
  flex-shrink: 0;
  color: var(--muted);
}

.swarm-head-icon.active {
  color: var(--accent);
}

.swarm-head-icon.ok {
  color: var(--green);
}

.swarm-head-icon.err {
  color: var(--red);
}

.swarm-head-icon.warn {
  color: var(--modified);
}

.swarm-title {
  font-weight: 600;
  font-size: 12px;
  color: var(--strong);
  flex-shrink: 0;
}

.swarm-desc {
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.swarm-model {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  flex-shrink: 0;
  min-width: 0;
  max-width: 50%;
  overflow: hidden;
  text-overflow: ellipsis;
}

@container (max-width: 420px) {
  .swarm-header {
    flex-wrap: wrap;
    gap: 4px;
  }

  .swarm-header-main {
    flex-basis: 100%;
  }

  .swarm-model {
    max-width: 100%;
  }
}

.swarm-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr));
  gap: 4px;
  padding: 6px;
}

.swarm-grid.compact {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 104px), 1fr));
  gap: 3px;
}

.swarm-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 22px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 2px;
  background: var(--bg);
  color: var(--fg);
  font-size: 11.5px;
  text-align: left;
  transition: background-color 80ms ease, border-color 80ms ease;
}

.swarm-cell.clickable {
  cursor: pointer;
}

.swarm-cell.clickable:hover {
  background: var(--hover);
  border-color: var(--control-border);
}

.swarm-cell.clickable:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.swarm-cell:disabled {
  cursor: default;
}

.cell-icon-slot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.cell-icon {
  width: 12px;
  height: 12px;
  font-size: 12px;
  flex-shrink: 0;
  color: var(--muted);
}

.phase-running .cell-icon {
  color: var(--accent);
}

.phase-completed .cell-icon {
  color: var(--green);
}

.phase-failed .cell-icon {
  color: var(--red);
}

.phase-cancelled .cell-icon,
.phase-suspended .cell-icon {
  color: var(--modified);
}

.cell-id {
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
  min-width: 3ch;
  flex-shrink: 0;
}

.phase-running .cell-id {
  color: var(--accent);
}

.cell-dots {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  font-family: Menlo, Monaco, Consolas, "DejaVu Sans Mono", monospace;
  font-size: 11.5px;
  line-height: 1;
  letter-spacing: 0;
}

.cell-dots.empty {
  width: 8ch;
}

.swarm-grid.compact .cell-dots.empty {
  width: 6ch;
}

.cell-braille {
  display: inline-block;
  width: 1ch;
  text-align: center;
  color: color-mix(in srgb, var(--muted) 45%, transparent);
}

.phase-running .cell-braille.filled,
.phase-completed .cell-braille.filled {
  color: var(--green);
}

.phase-failed .cell-braille {
  color: color-mix(in srgb, var(--red) 30%, transparent);
}

.phase-failed .cell-braille.filled {
  color: var(--red);
}

.phase-cancelled .cell-braille.filled {
  color: var(--modified);
}

.phase-queued .cell-braille.filled,
.phase-suspended .cell-braille.filled {
  color: var(--muted);
}

.cell-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
}

.phase-running .cell-label {
  color: var(--fg);
}

.phase-completed .cell-label {
  color: var(--fg);
}

.phase-failed .cell-label {
  color: var(--red);
}

.phase-cancelled .cell-label,
.phase-suspended .cell-label {
  color: var(--modified);
}

.swarm-prompt-preview {
  color: var(--muted);
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 6px 8px;
}

.swarm-error {
  color: var(--error-fg);
  font-size: 11.5px;
  white-space: pre-wrap;
  margin: 0 6px 6px;
  padding: 5px 8px;
  border-radius: 2px;
  border: 1px solid var(--error-border);
  background: var(--error-bg);
}

.swarm-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px 6px;
  border-top: 1px solid var(--border);
  background: var(--raised);
}

.swarm-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  font-size: 11.5px;
}

.swarm-status-icon {
  font-size: 12px;
  color: var(--muted);
}

.swarm-spin {
  color: var(--accent);
  animation: swarm-spin 1s linear infinite;
}

.swarm-status-icon.ok {
  color: var(--green);
}

.swarm-status-icon.err {
  color: var(--red);
}

.swarm-status-icon.warn {
  color: var(--modified);
}

.status-working .swarm-status-text {
  color: var(--accent);
}

.status-completed .swarm-status-text {
  color: var(--green);
}

.status-failed .swarm-status-text {
  color: var(--red);
}

.status-aborted .swarm-status-text,
.status-suspended .swarm-status-text {
  color: var(--modified);
}

.swarm-status-count {
  color: var(--muted);
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.swarm-pip-bar {
  flex: 1;
  height: 3px;
  display: flex;
  overflow: hidden;
  border-radius: 1px;
  background: color-mix(in srgb, var(--fg) 14%, transparent);
}

.pip-seg {
  height: 100%;
  transition: width 160ms ease-out;
}

.seg-completed {
  background: var(--green);
}

.seg-working {
  background: var(--accent);
}

.seg-suspended,
.seg-cancelled {
  background: var(--modified);
}

.seg-queued {
  background: color-mix(in srgb, var(--fg) 22%, transparent);
}

.seg-failed {
  background: var(--red);
}

@keyframes swarm-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>

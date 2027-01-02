<script setup lang="ts">
import { brand } from "@harness/brand";
import { OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { Tree, type TreeAction, type TreeNode } from "@harness/ui-components-tree";
import { useOptionalService, useService } from "@harness/ui-di";
import { openFileEditorTab, UiEditorService } from "@harness/ui-editor";
import { ContextMenu, MenuAction, type ResolvedMenuGroup } from "@harness/ui-menu";
import { UiTabsService } from "@harness/ui-tabs";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type {
  AutomationRunInfo,
  AutomationRunStatus,
  AutomationSnapshot,
} from "../types.ts";
import { UiAutomationService } from "./index.ts";

const automation = useService(UiAutomationService);
const sessions = useService(UiSessionManagerService);
const editor = useService(UiEditorService);
const tabs = useService(UiTabsService);
const gateway = useOptionalService(UiGatewayService);

const expandedIds = ref<string[]>([]);
const selectedIds = ref<string[]>([]);
const runsByAutomation = ref<Record<string, readonly AutomationRunInfo[]>>({});
const loadingRunsFor = ref<Set<string>>(new Set());
const now = ref(Date.now());

const contextMenuOpen = ref(false);
const contextMenuTargetId = ref<string | undefined>(undefined);
const contextMenuEvent = ref<MouseEvent | KeyboardEvent | undefined>(undefined);

let clockTimer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  clockTimer = setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => {
  if (clockTimer !== undefined) clearInterval(clockTimer);
});

const items = computed(() => automation.items.value);
const activeRuns = computed(() => automation.activeRuns.value);

async function loadRuns(automationId: string): Promise<void> {
  const nextSet = new Set(loadingRunsFor.value);
  nextSet.add(automationId);
  loadingRunsFor.value = nextSet;
  try {
    const rows = await automation.listRuns({ automationId, limit: 20 });
    runsByAutomation.value = { ...runsByAutomation.value, [automationId]: rows };
  } finally {
    const doneSet = new Set(loadingRunsFor.value);
    doneSet.delete(automationId);
    loadingRunsFor.value = doneSet;
  }
}

watch(
  expandedIds,
  (ids) => {
    for (const id of ids) {
      if (items.value.some((i) => i.id === id) && !(id in runsByAutomation.value)) {
        void loadRuns(id);
      }
    }
  },
  { flush: "post" },
);

watch(
  () => items.value.map((i) => `${i.id}:${i.lastRun?.id ?? ""}:${i.lastRun?.status ?? ""}`).join("|"),
  () => {
    for (const id of expandedIds.value) {
      if (items.value.some((i) => i.id === id)) {
        void loadRuns(id);
      }
    }
  },
);

function formatRelativeTime(targetMs: number | undefined): string {
  if (targetMs === undefined) return "";
  const diff = targetMs - now.value;
  const absSec = Math.floor(Math.abs(diff) / 1000);
  if (absSec < 60) return diff >= 0 ? `in ${absSec}s` : `${absSec}s ago`;
  const mins = Math.floor(absSec / 60);
  if (mins < 60) return diff >= 0 ? `in ${mins}m` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return diff >= 0 ? `in ${hrs}h ${mins % 60}m` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return diff >= 0 ? `in ${days}d` : `${days}d ago`;
}

function formatDuration(startedAt: number, finishedAt?: number): string {
  const end = finishedAt ?? now.value;
  const ms = Math.max(0, end - startedAt);
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function runDecoration(status: AutomationRunStatus): { icon: string; color?: string } {
  if (status === "success") return { icon: "i-codicon-pass", color: "var(--success, #73c991)" };
  if (status === "failed" || status === "interrupted") {
    return { icon: "i-codicon-error", color: "var(--error, #f14c4c)" };
  }
  if (status === "running") return { icon: "i-codicon-sync", color: "var(--warning, #cca700)" };
  return { icon: "i-codicon-circle-slash", color: "var(--muted)" };
}

function openLog(logPath: string): void {
  const harnessId = gateway?.defaultHarnessId.value;
  if (!harnessId) return;
  void openFileEditorTab(
    tabs,
    editor,
    { path: OsFsPath.create({ harnessId, path: logPath }) },
    { preview: true },
  );
}

const runLogPaths = computed(() => {
  const map = new Map<string, string>();
  for (const run of activeRuns.value) {
    if (run.logPath) map.set(`run:${run.id}`, run.logPath);
  }
  for (const rows of Object.values(runsByAutomation.value)) {
    for (const run of rows) {
      if (run.logPath) map.set(`run:${run.id}`, run.logPath);
    }
  }
  return map;
});

function toRunNode(run: AutomationRunInfo): TreeNode {
  const { icon, color } = runDecoration(run.status);
  const ago = formatRelativeTime(run.startedAt);
  const dur = formatDuration(run.startedAt, run.finishedAt);
  const actions: TreeAction[] = [];
  if (run.logPath) {
    actions.push({ id: `log:${run.logPath}`, label: "Open Log", icon: "i-codicon-output" });
  }
  if (run.status === "running") {
    actions.push({ id: `cancel:${run.id}`, label: "Cancel Run", icon: "i-codicon-debug-stop" });
  }
  if (typeof run.meta?.sessionId === "string") {
    actions.push({
      id: `session:${run.meta.sessionId}`,
      label: "Open Session",
      icon: "i-codicon-go-to-file",
    });
  }
  return {
    id: `run:${run.id}`,
    label: run.source,
    description: run.error ? `${ago} · ${dur} — ${run.error}` : `${ago} · ${dur}`,
    icon,
    actions: actions.length > 0 ? actions : undefined,
    decoration: {
      color,
      tooltip: run.error ?? new Date(run.startedAt).toLocaleString(),
    },
  };
}

function toAutomationNode(item: AutomationSnapshot): TreeNode {
  const nextWake = formatRelativeTime(item.nextWakeAt);
  const descParts = [item.stateLabel, nextWake || undefined].filter(
    (part): part is string => Boolean(part),
  );

  const actions: TreeAction[] = [];
  if (item.hasRunHandler && item.enabled) {
    actions.push({ id: `run:${item.id}`, label: "Run Now", icon: "i-codicon-play" });
  }
  actions.push({
    id: `toggle:${item.id}`,
    label: item.enabled ? "Disable" : "Enable",
    icon: item.enabled ? "i-codicon-debug-pause" : "i-codicon-debug-start",
  });

  const children: TreeNode[] = [];
  if (item.error) {
    children.push({
      id: `${item.id}:error`,
      label: item.error,
      icon: "i-codicon-error",
      decoration: { color: "var(--error, #f14c4c)", tooltip: item.error },
    });
  }

  if (item.stateData) {
    for (const [key, val] of Object.entries(item.stateData)) {
      const valueText = typeof val === "string" ? val : JSON.stringify(val);
      const isSession = key === "sessionId" && typeof val === "string";
      children.push({
        id: isSession ? `session:${val}` : `${item.id}:kv:${key}`,
        label: key,
        description: valueText,
        icon: isSession ? "i-codicon-comment-discussion" : "i-codicon-symbol-field",
      });
    }
  }

  const activeForItem = activeRuns.value.filter((r) => r.automationId === item.id);
  const activeIds = new Set(activeForItem.map((r) => r.id));
  const historyForItem = (runsByAutomation.value[item.id] ?? []).filter(
    (r) => !activeIds.has(r.id),
  );

  for (const run of activeForItem) children.push(toRunNode(run));
  for (const run of historyForItem) children.push(toRunNode(run));

  return {
    id: item.id,
    label: item.name,
    description: descParts.join(" · "),
    icon: "i-codicon-circuit-board",
    expandOnLabel: true,
    hasChildren: true,
    loading: loadingRunsFor.value.has(item.id),
    actions,
    decoration: {
      tooltip: item.description,
      faded: !item.enabled,
      badge: item.activeRunCount > 0 ? String(item.activeRunCount) : undefined,
      badgeColor: item.activeRunCount > 0 ? "var(--warning, #cca700)" : undefined,
      color:
        item.status === "faulted" || item.status === "load_error"
          ? "var(--error, #f14c4c)"
          : undefined,
    },
    children: expandedIds.value.includes(item.id) ? children : undefined,
  };
}

const treeNodes = computed<TreeNode[]>(() => items.value.map(toAutomationNode));

function handleActionId(actionId: string): void {
  if (actionId.startsWith("run:")) {
    void automation.trigger(actionId.slice(4));
  } else if (actionId.startsWith("toggle:")) {
    const id = actionId.slice(7);
    const item = items.value.find((i) => i.id === id);
    if (item) void automation.setEnabled(id, !item.enabled);
  } else if (actionId.startsWith("cancel:")) {
    void automation.cancelRun(actionId.slice(7));
  } else if (actionId.startsWith("log:")) {
    openLog(actionId.slice(4));
  } else if (actionId.startsWith("session:")) {
    sessions.open(brand<SessionId>(actionId.slice(8)));
  }
}

function onTreeAction(action: TreeAction): void {
  handleActionId(action.id);
}

function onTreeOpen(node: TreeNode): void {
  if (node.id.startsWith("session:")) {
    sessions.open(brand<SessionId>(node.id.slice(8)));
  } else if (node.id.startsWith("run:")) {
    const logPath = runLogPaths.value.get(node.id);
    if (logPath) openLog(logPath);
  }
}

function openContextMenu(node: TreeNode | undefined, event: MouseEvent | KeyboardEvent): void {
  if (!node) return;
  const item = items.value.find((i) => i.id === node.id);
  if (!item) return;
  contextMenuTargetId.value = item.id;
  contextMenuEvent.value = event;
  contextMenuOpen.value = true;
}

const contextMenuGroups = computed<readonly ResolvedMenuGroup[]>(() => {
  const item = items.value.find((i) => i.id === contextMenuTargetId.value);
  if (!item) return [];
  const actions: { item: MenuAction }[] = [];
  if (item.hasRunHandler) {
    actions.push({
      item: MenuAction.create({
        id: "run",
        label: "Run Now",
        icon: "i-codicon-play",
        disabled: !item.enabled,
        run: () => automation.trigger(item.id),
      }),
    });
  }
  if (item.hasState) {
    actions.push({
      item: MenuAction.create({
        id: "reset",
        label: "Reset State",
        icon: "i-codicon-discard",
        run: () => automation.resetState(item.id),
      }),
    });
  }
  actions.push({
    item: MenuAction.create({
      id: "refresh",
      label: "Refresh Runs",
      icon: "i-codicon-refresh",
      run: () => loadRuns(item.id),
    }),
  });
  actions.push({
    item: MenuAction.create({
      id: "toggle",
      label: item.enabled ? "Disable" : "Enable",
      icon: item.enabled ? "i-codicon-circle-slash" : "i-codicon-check",
      run: () => automation.setEnabled(item.id, !item.enabled),
    }),
  });
  return [{ id: "automation", items: actions }];
});
</script>

<template>
  <div class="panel-fill automations-panel">
    <div v-if="items.length === 0" class="panel-empty">
      No automations
    </div>

    <Tree
      v-else
      v-model:expanded-ids="expandedIds"
      v-model:selected-ids="selectedIds"
      :nodes="treeNodes"
      :multiple="false"
      expand-on-label
      aria-label="Automations"
      @action="onTreeAction"
      @open="onTreeOpen"
      @contextmenu="openContextMenu"
    />

    <ContextMenu
      v-model:open="contextMenuOpen"
      :event="contextMenuEvent"
      :groups="contextMenuGroups"
      label="Automation actions"
    />
  </div>
</template>

<style scoped>
.automations-panel {
  font-size: 13px;
  color: var(--fg);
}

.panel-empty {
  padding: 16px 14px;
  font-size: 12px;
  color: var(--muted);
}
</style>

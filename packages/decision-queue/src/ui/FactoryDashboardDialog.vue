<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Dialog, IconButton, Button. Adaptation: Razor-sharp 3-column VS Code Classic Factory Board: Needs You (with History toggle), Active sessions, and real embedded Factory Orchestrator ChatPanel. -->
<script setup lang="ts">
import { sessionPresetField } from "@harness/agent-preset/types";
import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import {
  UiSessionListService,
  UngroupedSessionBucket,
  WorkspaceSessionBucket,
  type SessionListItem,
} from "@harness/session-list/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import {
  FailedSessionStatus,
  RunningSessionStatus,
  UiSessionStatusService,
  WaitingForUserSessionStatus,
  type SessionStatusView,
} from "@harness/session-status/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { Button, IconButton } from "@harness/ui-components-base";
import { useOptionalService } from "@harness/ui-di";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import {
  UiInteractionService,
  UserInputInteraction,
  type InteractionEntry,
} from "@harness/user-interaction/ui";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from "reka-ui";
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowReactive, watch } from "vue";
import type { DecisionItem } from "../types.ts";
import EmbeddedOrchestratorChat from "./EmbeddedOrchestratorChat.vue";
import { UiDecisionQueueService } from "./service.ts";

const REVIEW_PRESETS = new Set(["review-orchestrator", "pr-reviewer"]);
const BUG_PRESETS = new Set(["bug-explorer", "bug-judge"]);

const queue = useOptionalService(UiDecisionQueueService);
const interactions = useOptionalService(UiInteractionService);
const sessionList = useOptionalService(UiSessionListService);
const sessionManager = useOptionalService(UiSessionManagerService);
const sessionTitles = useOptionalService(UiSessionTitleService);
const sessionStatus = useOptionalService(UiSessionStatusService);
const sessionDigests = useOptionalService(UiSessionDigestService);
const sessionArchive = useOptionalService(UiSessionArchiveService);
const workspaces = useOptionalService(UiWorkspaceManagerService);
const chatManager = useOptionalService(UiChatManagerService);

const HISTORY_PAGE_SIZE = 25;
const IDLE_COLLAPSE_LIMIT = 20;
const ARCHIVED_PREFETCH_PAGES = 5;

const showHistory = ref(false);
const historyVisibleLimit = ref(HISTORY_PAGE_SIZE);
const idleExpanded = ref(false);
const selectedWorkspaceFilter = ref<string>("all");
const workspaceFilterInitialized = ref(false);
const notesById = reactive<Record<string, string>>({});
const expandedNoteIds = reactive<Record<string, boolean>>({});
const expandedSummaryIds = reactive<Record<string, boolean>>({});
const resolvingId = ref<string | null>(null);
const resolveError = ref<string | null>(null);

const startingOrchestrator = ref(false);
const orchestratorError = ref<string | null>(null);
const pinnedOrchestratorSessionId = ref<SessionId | undefined>(undefined);
const embeddedChatRef = ref<{ focus(options?: { atEnd?: boolean }): void } | null>(null);

const open = computed({
  get: () => queue?.dialogOpen.value ?? false,
  set: (value: boolean) => {
    if (!queue) return;
    if (value) queue.openDialog();
    else queue.closeDialog();
  },
});

const workspaceOptions = computed(() => workspaces?.workspaces.value ?? []);

watch(
  [open, workspaceOptions, () => workspaces?.currentWorkspace.value?.id],
  ([isOpen, wsList, activeWsId]) => {
    if (!isOpen || workspaceFilterInitialized.value) return;
    if (activeWsId && wsList.some((ws) => ws.id === activeWsId)) {
      selectedWorkspaceFilter.value = activeWsId;
      workspaceFilterInitialized.value = true;
    } else if (wsList.length > 0) {
      workspaceFilterInitialized.value = true;
    }
  },
  { immediate: true },
);

watch(
  [open, workspaceOptions],
  ([isOpen, wsList]) => {
    if (!isOpen || !sessionList) return;
    for (const ws of wsList) {
      void sessionList.ensure(WorkspaceSessionBucket.create({ workspaceId: ws.id }));
    }
    void sessionList.ensure(UngroupedSessionBucket.create());
  },
  { immediate: true },
);

const archivedState = sessionArchive?.useArchived();
const locallyArchivedIds = shallowReactive(new Set<SessionId>());
if (sessionArchive) {
  sessionArchive.hooks.archive.use((id, next) => {
    locallyArchivedIds.add(id);
    next();
  });
}

const archivedIds = computed<ReadonlySet<SessionId>>(() => {
  const set = new Set<SessionId>(locallyArchivedIds);
  for (const entry of archivedState?.items.value ?? []) {
    set.add(entry.id);
  }
  return set;
});

watch(open, async (isOpen) => {
  if (!isOpen || !archivedState) return;
  locallyArchivedIds.clear();
  await archivedState.reload();
  for (
    let page = 1;
    page < ARCHIVED_PREFETCH_PAGES && open.value && archivedState.hasMore.value;
    page++
  ) {
    await archivedState.loadMore();
  }
});

watch(showHistory, (isHistory) => {
  if (!isHistory) historyVisibleLimit.value = HISTORY_PAGE_SIZE;
});

const pendingItems = computed(() => queue?.pendingItems.value ?? []);
const resolvedItems = computed(() => queue?.resolvedItems.value ?? []);
const visibleResolvedItems = computed(() =>
  resolvedItems.value.slice(0, historyVisibleLimit.value),
);
const hiddenHistoryCount = computed(() =>
  Math.max(0, resolvedItems.value.length - visibleResolvedItems.value.length),
);

interface PendingInteractionCard {
  readonly id: string;
  readonly sessionId: SessionId;
  readonly sessionTitle: string;
  readonly summary: string;
  readonly createdAt: number;
}

const pendingInteractionCards = computed<readonly PendingInteractionCard[]>(() => {
  const activeMap = interactions?.active.value;
  if (!activeMap || activeMap.size === 0) return [];
  const cards: PendingInteractionCard[] = [];
  for (const [sessionId, entries] of activeMap) {
    const title = sessionTitles?.title(sessionId) ?? sessionId;
    for (const entry of entries) {
      cards.push({
        id: entry.id,
        sessionId,
        sessionTitle: title,
        summary: describeInteraction(entry),
        createdAt: entry.createdAt,
      });
    }
  }
  return cards.sort((a, b) => b.createdAt - a.createdAt);
});

const needsYouCount = computed(
  () => pendingItems.value.length + pendingInteractionCards.value.length,
);

type SessionRoleTag = "Review" | "Bug" | "Dev";

type SessionStateLabel = "Running" | "Waiting" | "Error";

interface SessionRow {
  readonly id: SessionId;
  readonly title: string;
  readonly workspaceId?: WorkspaceId;
  readonly presetId?: string;
  readonly roleTag: SessionRoleTag;
  readonly statusView: SessionStatusView;
  readonly statusLabel?: SessionStateLabel;
  readonly isRunning: boolean;
  readonly priority: number;
  readonly updatedAt: number;
}

const mergedSessionListItems = computed<readonly SessionListItem[]>(() => {
  if (!sessionList) return [];
  const byId = new Map<SessionId, SessionListItem>();

  for (const ws of workspaceOptions.value) {
    const view = sessionList.bucket(WorkspaceSessionBucket.create({ workspaceId: ws.id }));
    for (const item of view.items) {
      byId.set(item.id, item);
    }
  }
  for (const item of sessionList.bucket(UngroupedSessionBucket.create()).items) {
    byId.set(item.id, item);
  }
  for (const item of sessionList.hotItems.value) {
    byId.set(item.id, item);
  }

  const archived = archivedIds.value;
  return Array.from(byId.values()).filter((item) => !archived.has(item.id));
});

watch(
  [open, () => mergedSessionListItems.value.map((item) => item.id)],
  ([isOpen, ids]) => {
    if (!isOpen || !sessionDigests || ids.length === 0) return;
    void sessionDigests.ensure(ids);
  },
  { immediate: true },
);

function statusPriority(sessionId: SessionId): number {
  const status = sessionStatus?.get(sessionId);
  if (status instanceof FailedSessionStatus) return 3;
  if (status instanceof WaitingForUserSessionStatus) return 2;
  if (status instanceof RunningSessionStatus) return 1;
  return 0;
}

function resolveRoleTag(presetId: string | undefined, title: string): SessionRoleTag {
  if (presetId && REVIEW_PRESETS.has(presetId)) return "Review";
  if (presetId && BUG_PRESETS.has(presetId)) return "Bug";
  const lower = title.toLowerCase();
  if (lower.includes("review")) return "Review";
  if (lower.includes("bug")) return "Bug";
  return "Dev";
}

function resolveLiveStatus(
  sessionId: SessionId,
  fallback: SessionStatusView | undefined,
): {
  readonly statusView: SessionStatusView;
  readonly statusLabel?: SessionStateLabel;
  readonly isRunning: boolean;
} {
  const live = sessionStatus?.get(sessionId);
  if (live instanceof RunningSessionStatus) {
    const view = sessionStatus!.present(live);
    return {
      statusView: {
        ...view,
        icon: "i-codicon-loading",
        color: "var(--h-accent)",
        pulse: false,
      },
      statusLabel: "Running",
      isRunning: true,
    };
  }
  if (live instanceof WaitingForUserSessionStatus) {
    const view = sessionStatus!.present(live);
    return {
      statusView: { ...view, color: "var(--h-warning-fg)" },
      statusLabel: "Waiting",
      isRunning: false,
    };
  }
  if (live instanceof FailedSessionStatus) {
    const view = sessionStatus!.present(live);
    return {
      statusView: { ...view, color: "var(--h-red)" },
      statusLabel: "Error",
      isRunning: false,
    };
  }
  if (live) {
    return { statusView: sessionStatus!.present(live), isRunning: false };
  }
  return {
    statusView: fallback ?? { icon: "i-codicon-comment" },
    isRunning: false,
  };
}

const allSessions = computed<readonly SessionRow[]>(() =>
  mergedSessionListItems.value.map((item) => {
    const digest = sessionDigests?.get(item.id);
    const preset = digest?.get(sessionPresetField);
    const presetId = preset?.id ? String(preset.id) : undefined;
    const title = item.title || sessionTitles?.title(item.id) || "Untitled session";
    const { statusView, statusLabel, isRunning } = resolveLiveStatus(item.id, item.status);
    return {
      id: item.id,
      title,
      workspaceId: item.workspaceId,
      presetId,
      roleTag: resolveRoleTag(presetId, title),
      statusView,
      statusLabel,
      isRunning,
      priority: statusPriority(item.id),
      updatedAt: item.updatedAt,
    };
  }),
);

function isFactoryOrchestrator(row: SessionRow): boolean {
  return row.presetId !== undefined
    ? row.presetId === "factory-orchestrator"
    : row.title === "Factory Orchestrator";
}

const factoryOrchestratorSession = computed<SessionRow | undefined>(() =>
  allSessions.value.find(isFactoryOrchestrator),
);

const orchestratorSessionId = computed<SessionId | undefined>(
  () => factoryOrchestratorSession.value?.id ?? pinnedOrchestratorSessionId.value,
);

const orchestratorStatus = computed(() => {
  if (factoryOrchestratorSession.value) {
    return {
      statusView: factoryOrchestratorSession.value.statusView,
      isRunning: factoryOrchestratorSession.value.isRunning,
    };
  }
  if (orchestratorSessionId.value) {
    return resolveLiveStatus(orchestratorSessionId.value, { icon: "i-codicon-layers" });
  }
  return { statusView: { icon: "i-codicon-layers" }, isRunning: false };
});

const DEFAULT_COL_WIDTHS: readonly [number, number, number] = [30, 24, 46];
const MIN_COL_PCT = 18;
const COL_WIDTHS_STORAGE_KEY = "harness.factoryBoard.colWidths";

function loadColWidths(): [number, number, number] {
  try {
    const raw = localStorage.getItem(COL_WIDTHS_STORAGE_KEY);
    if (!raw) return [...DEFAULT_COL_WIDTHS];
    const parsed: unknown = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      parsed.every((n) => typeof n === "number" && Number.isFinite(n) && n >= MIN_COL_PCT)
    ) {
      const sum = parsed[0] + parsed[1] + parsed[2];
      if (sum > 0) {
        return [(parsed[0] / sum) * 100, (parsed[1] / sum) * 100, (parsed[2] / sum) * 100];
      }
    }
  } catch {
    // Ignore storage errors and fall back to defaults.
  }
  return [...DEFAULT_COL_WIDTHS];
}

function saveColWidths(widths: readonly [number, number, number]): void {
  try {
    localStorage.setItem(COL_WIDTHS_STORAGE_KEY, JSON.stringify(widths));
  } catch {
    // Ignore storage errors.
  }
}

const colWidths = ref<[number, number, number]>(loadColWidths());
const boardRef = ref<HTMLElement | null>(null);
const draggingHandle = ref<0 | 1 | null>(null);
let dragStartX = 0;
let dragStartWidths: [number, number, number] = [...DEFAULT_COL_WIDTHS];
let dragBoardWidth = 0;

const boardStyle = computed(() => ({
  "--col-0": `${colWidths.value[0]}fr`,
  "--col-1": `${colWidths.value[1]}fr`,
  "--col-2": `${colWidths.value[2]}fr`,
}));

function startResize(handle: 0 | 1, event: PointerEvent): void {
  const board = boardRef.value;
  if (!board || event.button !== 0) return;
  const target = event.currentTarget as HTMLElement | null;
  target?.setPointerCapture(event.pointerId);
  draggingHandle.value = handle;
  dragStartX = event.clientX;
  dragStartWidths = [...colWidths.value];
  dragBoardWidth = Math.max(1, board.getBoundingClientRect().width - 8);
}

function onResizeMove(event: PointerEvent): void {
  const handle = draggingHandle.value;
  if (handle === null || dragBoardWidth <= 0) return;
  const deltaPct = ((event.clientX - dragStartX) / dragBoardWidth) * 100;
  const next: [number, number, number] = [...dragStartWidths];
  if (handle === 0) {
    const pairTotal = dragStartWidths[0] + dragStartWidths[1];
    const col0 = Math.min(
      pairTotal - MIN_COL_PCT,
      Math.max(MIN_COL_PCT, dragStartWidths[0] + deltaPct),
    );
    next[0] = col0;
    next[1] = pairTotal - col0;
  } else {
    const pairTotal = dragStartWidths[1] + dragStartWidths[2];
    const col1 = Math.min(
      pairTotal - MIN_COL_PCT,
      Math.max(MIN_COL_PCT, dragStartWidths[1] + deltaPct),
    );
    next[1] = col1;
    next[2] = pairTotal - col1;
  }
  colWidths.value = next;
}

function endResize(event: PointerEvent): void {
  if (draggingHandle.value === null) return;
  const target = event.currentTarget as HTMLElement | null;
  if (target?.hasPointerCapture(event.pointerId)) {
    target.releasePointerCapture(event.pointerId);
  }
  draggingHandle.value = null;
  saveColWidths(colWidths.value);
}

function resetColWidths(): void {
  colWidths.value = [...DEFAULT_COL_WIDTHS];
  saveColWidths(colWidths.value);
}

function shouldStackOptions(item: DecisionItem): boolean {
  return item.options.length > 2 || item.options.some((o) => o.label.length > 28);
}

const activeSessions = computed<readonly SessionRow[]>(() => {
  const wsFilter = selectedWorkspaceFilter.value;
  return allSessions.value
    .filter((row) => {
      if (isFactoryOrchestrator(row)) return false;
      if (wsFilter !== "all" && String(row.workspaceId ?? "") !== wsFilter) return false;
      return true;
    })
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.updatedAt - a.updatedAt;
    });
});

const runningActiveCount = computed(
  () => activeSessions.value.filter((row) => row.isRunning).length,
);

const busySessions = computed<readonly SessionRow[]>(() =>
  activeSessions.value.filter((row) => row.priority > 0),
);

const idleSessions = computed<readonly SessionRow[]>(() =>
  activeSessions.value.filter((row) => row.priority === 0),
);

const visibleIdleSessions = computed<readonly SessionRow[]>(() =>
  idleExpanded.value ? idleSessions.value : idleSessions.value.slice(0, IDLE_COLLAPSE_LIMIT),
);

interface SessionGroup {
  readonly key: "busy" | "idle";
  readonly showDivider: boolean;
  readonly dividerLabel?: string;
  readonly rows: readonly SessionRow[];
}

const sessionGroups = computed<readonly SessionGroup[]>(() => {
  const groups: SessionGroup[] = [];
  if (busySessions.value.length > 0) {
    groups.push({ key: "busy", showDivider: false, rows: busySessions.value });
  }
  if (idleSessions.value.length > 0) {
    groups.push({
      key: "idle",
      showDivider: busySessions.value.length > 0,
      dividerLabel: `Idle · ${idleSessions.value.length}`,
      rows: visibleIdleSessions.value,
    });
  }
  return groups;
});

function kindBadgeClass(kind: string): string {
  switch (kind.toLowerCase()) {
    case "merge":
      return "badge-merge";
    case "escalation":
      return "badge-warn";
    case "design":
      return "badge-accent";
    default:
      return "";
  }
}

const copiedEvidenceKey = ref<string | null>(null);
let copiedEvidenceTimer: ReturnType<typeof setTimeout> | undefined;

async function copyEvidencePath(itemId: string, idx: number, path: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(path);
    const key = `${itemId}:${idx}`;
    copiedEvidenceKey.value = key;
    if (copiedEvidenceTimer !== undefined) clearTimeout(copiedEvidenceTimer);
    copiedEvidenceTimer = setTimeout(() => {
      if (copiedEvidenceKey.value === key) copiedEvidenceKey.value = null;
      copiedEvidenceTimer = undefined;
    }, 1500);
  } catch {
    // Ignore clipboard permission errors.
  }
}

onBeforeUnmount(() => {
  if (copiedEvidenceTimer !== undefined) clearTimeout(copiedEvidenceTimer);
});

function describeInteraction(entry: InteractionEntry): string {
  if (entry.request instanceof UserInputInteraction && entry.request.questions.length > 0) {
    const first = entry.request.questions[0];
    return first.header ? `${first.header}: ${first.question}` : first.question;
  }
  return "Waiting for input.";
}

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return `${Math.floor(diffHr / 24)}d`;
}

function isSummaryExpandable(summary: string): boolean {
  return summary.length > 100 || summary.split("\n").length > 2;
}

function toggleSummary(id: string): void {
  expandedSummaryIds[id] = !expandedSummaryIds[id];
}

function isHttpUrl(urlOrPath: string): boolean {
  return /^https?:\/\//i.test(urlOrPath);
}

function resolvedOptionLabel(item: DecisionItem): string {
  if (!item.resolution) return "";
  return (
    item.options.find((o) => o.id === item.resolution?.optionId)?.label ?? item.resolution.optionId
  );
}

function jumpToSession(sessionId: SessionId): void {
  queue?.closeDialog();
  sessionManager?.open(sessionId);
}

async function handleResolve(item: DecisionItem, optionId: string): Promise<void> {
  if (!queue || resolvingId.value) return;
  resolvingId.value = item.id;
  resolveError.value = null;
  try {
    const note = notesById[item.id]?.trim();
    await queue.resolve(item.id, optionId, note || undefined);
    delete notesById[item.id];
    delete expandedNoteIds[item.id];
    delete expandedSummaryIds[item.id];
  } catch (error) {
    resolveError.value = error instanceof Error ? error.message : String(error);
  } finally {
    resolvingId.value = null;
  }
}

async function ensureOrchestratorStarted(): Promise<SessionId | undefined> {
  if (orchestratorSessionId.value) return orchestratorSessionId.value;
  if (!queue || startingOrchestrator.value) return undefined;
  startingOrchestrator.value = true;
  orchestratorError.value = null;
  try {
    const targetWorkspaceId =
      selectedWorkspaceFilter.value !== "all"
        ? (selectedWorkspaceFilter.value as WorkspaceId)
        : workspaces?.currentWorkspace.value?.id;
    const result = await queue.startOrchestrator(targetWorkspaceId);
    pinnedOrchestratorSessionId.value = result.sessionId;
    return result.sessionId;
  } catch (error) {
    orchestratorError.value = error instanceof Error ? error.message : String(error);
    return undefined;
  } finally {
    startingOrchestrator.value = false;
  }
}

const IGNORED_OUTSIDE_SELECTORS = [
  ".ui-notification-stack",
  ".popup-menu",
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tooltip"]',
  '[role="alertdialog"]',
  "[data-reka-popper-content-wrapper]",
].join(", ");

function handleInteractOutside(event: {
  target: EventTarget | null;
  detail?: { originalEvent?: Event };
  preventDefault(): void;
}): void {
  const target = event.detail?.originalEvent?.target ?? event.target;
  if (!(target instanceof Element)) return;
  if (target.closest(IGNORED_OUTSIDE_SELECTORS)) {
    event.preventDefault();
    return;
  }
  const dialog = target.closest('[role="dialog"]');
  if (dialog && !dialog.classList.contains("factory-dialog")) {
    event.preventDefault();
  }
}

async function askOrchestratorAbout(row: SessionRow): Promise<void> {
  const targetId = await ensureOrchestratorStarted();
  if (!targetId) return;
  await nextTick();
  const promptPrefix = `Check session "${row.title}" (${row.id}): `;
  const composer = chatManager?.scope(targetId).getOptional(UiComposerService);
  if (composer) {
    composer.draft.value = withDraftText(composer.draft.value, promptPrefix);
    await nextTick();
    embeddedChatRef.value?.focus({ atEnd: true });
    return;
  }
  await queue?.sendToOrchestrator(
    `Please check the status of session "${row.title}" (${row.id}) and suggest next steps.`,
  );
}
</script>

<template>
  <DialogRoot v-if="queue" v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="dialog-overlay factory-backdrop" />
      <DialogContent
        class="factory-dialog"
        aria-modal="true"
        @escape-key-down="($event.isComposing || $event.keyCode === 229) && $event.preventDefault()"
        @pointer-down-outside="handleInteractOutside"
        @interact-outside="handleInteractOutside"
      >
        <header class="factory-header">
          <div class="factory-header-left">
            <span class="i-codicon-project factory-header-icon" aria-hidden="true" />
            <DialogTitle class="factory-title">Factory</DialogTitle>
            <select
              v-if="workspaceOptions.length > 1"
              v-model="selectedWorkspaceFilter"
              class="workspace-select"
              aria-label="Filter by workspace"
            >
              <option value="all">All workspaces</option>
              <option v-for="ws in workspaceOptions" :key="ws.id" :value="ws.id">
                {{ ws.name }}
              </option>
            </select>
          </div>

          <div class="factory-header-right">
            <button
              type="button"
              class="history-toggle"
              :class="{ active: showHistory }"
              @click="showHistory = !showHistory"
            >
              History ({{ resolvedItems.length }})
            </button>
            <DialogClose as-child>
              <IconButton icon="i-codicon-close" label="Close (Esc)" />
            </DialogClose>
          </div>
        </header>

        <DialogDescription class="sr-only">
          Three-column Factory board: human decisions, active sessions, and embedded Factory
          Orchestrator chat.
        </DialogDescription>

        <div
          ref="boardRef"
          class="factory-board"
          :class="{ 'is-resizing': draggingHandle !== null }"
          :style="boardStyle"
        >
          <!-- Column 1 (~32%): Needs You / History -->
          <section
            class="board-col"
            :class="{ 'col-attention': !showHistory && needsYouCount > 0 }"
            aria-label="Needs You"
          >
            <div class="col-header">
              <span class="col-title">
                {{ showHistory ? "History" : "Needs You" }}
              </span>
              <span
                class="col-count"
                :class="{ 'col-count-warn': !showHistory && needsYouCount > 0 }"
              >
                {{ showHistory ? resolvedItems.length : needsYouCount }}
              </span>
            </div>

            <div v-if="resolveError" class="inline-error-bar">{{ resolveError }}</div>

            <div class="col-scroll">
              <template v-if="!showHistory">
                <article v-for="item in pendingItems" :key="item.id" class="card">
                  <div class="card-top">
                    <span class="badge" :class="kindBadgeClass(item.kind)">{{ item.kind }}</span>
                    <span class="time">{{ formatRelativeTime(item.createdAt) }}</span>
                  </div>
                  <h3 class="card-title">{{ item.title }}</h3>
                  <p
                    class="card-summary"
                    :class="{
                      expanded: expandedSummaryIds[item.id],
                      expandable: isSummaryExpandable(item.summary),
                    }"
                    :title="expandedSummaryIds[item.id] ? undefined : item.summary"
                    @click="isSummaryExpandable(item.summary) && toggleSummary(item.id)"
                  >
                    {{ item.summary }}
                  </p>
                  <button
                    v-if="isSummaryExpandable(item.summary)"
                    type="button"
                    class="subtle-link summary-toggle"
                    @click="toggleSummary(item.id)"
                  >
                    {{ expandedSummaryIds[item.id] ? "Show less" : "Show more" }}
                  </button>

                  <div v-if="item.evidence && item.evidence.length > 0" class="evidence-list">
                    <template v-for="(ev, idx) in item.evidence" :key="idx">
                      <a
                        v-if="isHttpUrl(ev.urlOrPath)"
                        class="evidence-chip evidence-link"
                        :href="ev.urlOrPath"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span class="i-codicon-link-external" aria-hidden="true" />
                        <span>{{ ev.label }}</span>
                      </a>
                      <button
                        v-else
                        type="button"
                        class="evidence-chip evidence-copy"
                        :title="`Copy: ${ev.urlOrPath}`"
                        @click="copyEvidencePath(item.id, idx, ev.urlOrPath)"
                      >
                        <span
                          :class="
                            copiedEvidenceKey === `${item.id}:${idx}`
                              ? 'i-codicon-check evidence-copied-icon'
                              : 'i-codicon-file-code'
                          "
                          aria-hidden="true"
                        />
                        <span>{{ ev.label }}</span>
                      </button>
                    </template>
                  </div>

                  <input
                    v-if="expandedNoteIds[item.id]"
                    v-model="notesById[item.id]"
                    type="text"
                    class="note-input"
                    placeholder="Optional note…"
                    :disabled="resolvingId === item.id"
                  />

                  <div
                    class="option-row"
                    :class="{ 'option-row-stacked': shouldStackOptions(item) }"
                  >
                    <Button
                      v-for="opt in item.options"
                      :key="opt.id"
                      :variant="opt.recommended ? 'primary' : 'secondary'"
                      :disabled="resolvingId === item.id"
                      @click="handleResolve(item, opt.id)"
                    >
                      {{ opt.label }}
                    </Button>
                  </div>

                  <div class="card-actions">
                    <button
                      type="button"
                      class="subtle-link"
                      @click="expandedNoteIds[item.id] = !expandedNoteIds[item.id]"
                    >
                      {{ expandedNoteIds[item.id] ? "Hide note" : "+ Note" }}
                    </button>
                    <button
                      v-if="item.replyToSessionId"
                      type="button"
                      class="subtle-link"
                      @click="jumpToSession(item.replyToSessionId)"
                    >
                      Open →
                    </button>
                  </div>
                </article>

                <article
                  v-for="card in pendingInteractionCards"
                  :key="card.id"
                  class="card interaction-card"
                >
                  <div class="card-top">
                    <span class="badge badge-warn">interaction</span>
                    <span class="time">{{ formatRelativeTime(card.createdAt) }}</span>
                  </div>
                  <h3 class="card-title">{{ card.sessionTitle }}</h3>
                  <p
                    class="card-summary"
                    :class="{
                      expanded: expandedSummaryIds[card.id],
                      expandable: isSummaryExpandable(card.summary),
                    }"
                    :title="expandedSummaryIds[card.id] ? undefined : card.summary"
                    @click="isSummaryExpandable(card.summary) && toggleSummary(card.id)"
                  >
                    {{ card.summary }}
                  </p>
                  <button
                    v-if="isSummaryExpandable(card.summary)"
                    type="button"
                    class="subtle-link summary-toggle"
                    @click="toggleSummary(card.id)"
                  >
                    {{ expandedSummaryIds[card.id] ? "Show less" : "Show more" }}
                  </button>
                  <div class="card-actions">
                    <button
                      type="button"
                      class="subtle-link"
                      @click="jumpToSession(card.sessionId)"
                    >
                      Open session →
                    </button>
                  </div>
                </article>

                <p v-if="needsYouCount === 0" class="empty-line">All clear</p>
              </template>

              <template v-else>
                <article
                  v-for="item in visibleResolvedItems"
                  :key="item.id"
                  class="card resolved-card"
                >
                  <div class="card-top">
                    <span class="badge" :class="kindBadgeClass(item.kind)">{{ item.kind }}</span>
                    <span class="time">
                      {{ item.resolution ? formatRelativeTime(item.resolution.resolvedAt) : "" }}
                    </span>
                  </div>
                  <h3 class="card-title">{{ item.title }}</h3>
                  <p
                    v-if="item.summary"
                    class="card-summary"
                    :class="{
                      expanded: expandedSummaryIds[item.id],
                      expandable: isSummaryExpandable(item.summary),
                    }"
                    :title="expandedSummaryIds[item.id] ? undefined : item.summary"
                    @click="isSummaryExpandable(item.summary) && toggleSummary(item.id)"
                  >
                    {{ item.summary }}
                  </p>
                  <button
                    v-if="item.summary && isSummaryExpandable(item.summary)"
                    type="button"
                    class="subtle-link summary-toggle"
                    @click="toggleSummary(item.id)"
                  >
                    {{ expandedSummaryIds[item.id] ? "Show less" : "Show more" }}
                  </button>
                  <div v-if="item.resolution" class="resolution-row">
                    <span class="resolution-badge">
                      <span class="i-codicon-check" aria-hidden="true" />
                      {{ resolvedOptionLabel(item) }}
                    </span>
                    <span v-if="item.resolution.note" class="resolution-note">
                      “{{ item.resolution.note }}”
                    </span>
                  </div>
                </article>

                <button
                  v-if="hiddenHistoryCount > 0"
                  type="button"
                  class="subtle-link list-more-btn"
                  @click="historyVisibleLimit += HISTORY_PAGE_SIZE"
                >
                  Show more ({{ hiddenHistoryCount }} remaining)
                </button>

                <p v-if="resolvedItems.length === 0" class="empty-line">No resolved decisions</p>
              </template>
            </div>
          </section>

          <!-- Column 2 (~24%): Active Sessions -->
          <div
            class="col-resizer"
            :class="{ active: draggingHandle === 0 }"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Needs You and Active columns"
            title="Drag to resize · Double-click to reset"
            @pointerdown="startResize(0, $event)"
            @pointermove="onResizeMove"
            @pointerup="endResize"
            @pointercancel="endResize"
            @dblclick="resetColWidths"
          />
          <section class="board-col" aria-label="Active Sessions">
            <div class="col-header">
              <span class="col-title">Active</span>
              <span class="col-header-meta">
                <span v-if="runningActiveCount > 0" class="status-label status-label-running">
                  {{ runningActiveCount }} running
                </span>
                <span class="col-count">{{ activeSessions.length }}</span>
              </span>
            </div>

            <div class="col-scroll">
              <template v-for="group in sessionGroups" :key="group.key">
                <div v-if="group.showDivider" class="session-divider">
                  <span>{{ group.dividerLabel }}</span>
                </div>

                <div v-for="row in group.rows" :key="row.id" class="session-item">
                  <span
                    class="status-icon"
                    :class="[
                      row.statusView.icon,
                      { 'status-spin': row.isRunning, 'status-pulse': row.statusView.pulse },
                    ]"
                    :style="row.statusView.color ? { color: row.statusView.color } : undefined"
                    :title="row.statusView.tooltip"
                    aria-hidden="true"
                  />
                  <span class="role-tag" :class="`role-${row.roleTag.toLowerCase()}`">
                    {{ row.roleTag }}
                  </span>
                  <button
                    type="button"
                    class="session-title-btn"
                    :title="row.title"
                    @click="jumpToSession(row.id)"
                  >
                    {{ row.title }}
                  </button>
                  <span
                    v-if="row.statusLabel"
                    class="status-label"
                    :class="`status-label-${row.statusLabel.toLowerCase()}`"
                  >
                    {{ row.statusLabel }}
                  </span>
                  <span class="session-right">
                    <span class="time session-time">{{ formatRelativeTime(row.updatedAt) }}</span>
                    <span class="hover-actions">
                      <button type="button" class="mini-action" @click="jumpToSession(row.id)">
                        Open
                      </button>
                      <button type="button" class="mini-action" @click="askOrchestratorAbout(row)">
                        Ask
                      </button>
                    </span>
                  </span>
                </div>
              </template>

              <button
                v-if="idleSessions.length > IDLE_COLLAPSE_LIMIT"
                type="button"
                class="subtle-link list-more-btn"
                @click="idleExpanded = !idleExpanded"
              >
                {{ idleExpanded ? "Show less" : `Show all (${idleSessions.length})` }}
              </button>

              <p v-if="activeSessions.length === 0" class="empty-line">No active sessions</p>
            </div>
          </section>

          <!-- Column 3 (~46%): Real Embedded Orchestrator Chat -->
          <div
            class="col-resizer"
            :class="{ active: draggingHandle === 1 }"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Active and Orchestrator columns"
            title="Drag to resize · Double-click to reset"
            @pointerdown="startResize(1, $event)"
            @pointermove="onResizeMove"
            @pointerup="endResize"
            @pointercancel="endResize"
            @dblclick="resetColWidths"
          />
          <section class="board-col orchestrator-col" aria-label="Orchestrator">
            <div class="col-header">
              <span class="col-title">
                <span
                  class="status-icon"
                  :class="[
                    orchestratorStatus.statusView.icon,
                    {
                      'status-spin': orchestratorStatus.isRunning,
                      'status-pulse': orchestratorStatus.statusView.pulse,
                    },
                  ]"
                  :style="
                    orchestratorStatus.statusView.color
                      ? { color: orchestratorStatus.statusView.color }
                      : undefined
                  "
                  aria-hidden="true"
                />
                Orchestrator
              </span>
              <button
                v-if="orchestratorSessionId"
                type="button"
                class="open-tab-icon"
                title="Open in full tab"
                aria-label="Open Orchestrator in full tab"
                @click="jumpToSession(orchestratorSessionId)"
              >
                ↗
              </button>
            </div>

            <EmbeddedOrchestratorChat
              v-if="orchestratorSessionId"
              ref="embeddedChatRef"
              :session-id="orchestratorSessionId"
            />

            <div v-else class="orchestrator-empty">
              <Button
                variant="primary"
                :disabled="startingOrchestrator"
                @click="ensureOrchestratorStarted()"
              >
                {{ startingOrchestrator ? "Starting…" : "Start Orchestrator" }}
              </Button>
              <p v-if="orchestratorError" class="orchestrator-error">{{ orchestratorError }}</p>
            </div>
          </section>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.factory-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: var(--h-shadow);
}

.factory-dialog {
  position: fixed;
  top: 50%;
  left: 50%;
  z-index: 1201;
  display: flex;
  flex-direction: column;
  width: 96vw;
  height: 92dvh;
  max-width: 1920px;
  max-height: calc(100dvh - 16px);
  transform: translate(-50%, -50%);
  overflow: hidden;
  border: 1px solid var(--h-border);
  border-radius: 6px;
  background: var(--h-bg);
  color: var(--h-fg);
  font-size: 13px;
  line-height: 1.4;
  box-shadow: 0 14px 44px var(--h-shadow);
}

.factory-dialog:focus {
  outline: none;
}

.factory-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 40px;
  padding: 0 8px 0 14px;
  border-bottom: 1px solid var(--h-border);
  background: var(--h-surface);
  flex-shrink: 0;
}

.factory-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.factory-header-icon {
  font-size: 14px;
  color: var(--h-accent);
  flex-shrink: 0;
}

.factory-title {
  margin: 0;
  color: var(--h-strong);
  font-size: 13px;
  font-weight: 600;
}

.workspace-select {
  height: 22px;
  max-width: 180px;
  padding: 0 6px;
  border: 1px solid var(--h-control-border);
  border-radius: 3px;
  background: var(--h-input);
  color: var(--h-fg);
  font-size: 11px;
}

.workspace-select:focus {
  outline: none;
  border-color: var(--h-selection-border);
}

.factory-header-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.history-toggle {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--h-border);
  border-radius: 3px;
  background: transparent;
  color: var(--h-muted);
  font-size: 11.5px;
  cursor: pointer;
}

.history-toggle:hover {
  background: var(--h-hover);
  color: var(--h-fg);
}

.history-toggle.active {
  border-color: var(--h-selection-border);
  background: var(--h-selected);
  color: var(--h-strong);
}

.factory-board {
  display: grid;
  grid-template-columns:
    minmax(0, var(--col-0, 30fr))
    4px
    minmax(0, var(--col-1, 24fr))
    4px
    minmax(0, var(--col-2, 46fr));
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.factory-board.is-resizing {
  user-select: none;
  cursor: col-resize;
}

.col-resizer {
  position: relative;
  cursor: col-resize;
  background: transparent;
  touch-action: none;
}

.col-resizer::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: var(--h-border);
  transition: background-color 120ms ease;
}

.col-resizer:hover::before,
.col-resizer.active::before {
  width: 2px;
  background: var(--h-accent);
}

.board-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--h-bg);
}

.col-attention {
  box-shadow: inset 0 2px 0 var(--h-warning-fg);
}

.col-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 32px;
  padding: 0 12px;
  border-bottom: 1px solid var(--h-border);
  background: var(--h-surface);
  flex-shrink: 0;
}

.col-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--h-strong);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

.col-header-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.col-count {
  color: var(--h-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.col-count-warn {
  padding: 0 6px;
  border-radius: 9px;
  background: var(--h-warning-bg);
  color: var(--h-warning-fg);
  font-weight: 600;
}

.inline-error-bar {
  padding: 4px 12px;
  border-bottom: 1px solid var(--h-error-border);
  background: var(--h-error-bg);
  color: var(--h-error-fg);
  font-size: 11.5px;
  flex-shrink: 0;
}

.col-scroll {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px;
}

.card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 11px;
  border: 1px solid var(--h-border);
  border-radius: 4px;
  background: var(--h-raised);
}

.interaction-card {
  border-left: 2px solid var(--h-accent);
}

.resolved-card {
  opacity: 0.85;
}

.card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.badge {
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--h-selected);
  color: var(--h-strong);
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
}

.badge-warn {
  background: var(--h-warning-bg);
  color: var(--h-warning-fg);
}

.badge-merge {
  background: color-mix(in srgb, var(--h-green) 14%, transparent);
  color: var(--h-green);
}

.badge-accent {
  background: var(--h-selected);
  color: var(--h-accent);
}

.time {
  color: var(--h-muted);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.card-title {
  margin: 0;
  color: var(--h-strong);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.35;
}

.card-summary {
  margin: 0;
  color: var(--h-fg);
  font-size: 12px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
}

.card-summary.expanded {
  display: block;
  overflow: visible;
  -webkit-line-clamp: unset;
}

.card-summary.expandable {
  cursor: pointer;
}

.summary-toggle {
  align-self: flex-start;
}

.evidence-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.evidence-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border: 1px solid var(--h-border);
  border-radius: 3px;
  background: var(--h-code);
  color: var(--h-fg);
  font-size: 10.5px;
  text-decoration: none;
}

.evidence-link:hover,
.evidence-copy:hover {
  border-color: var(--h-accent);
  color: var(--h-accent);
}

.evidence-copy {
  cursor: pointer;
}

.evidence-copied-icon {
  color: var(--h-green);
}

.note-input {
  width: 100%;
  height: 26px;
  padding: 0 7px;
  border: 1px solid var(--h-control-border);
  border-radius: 3px;
  background: var(--h-input);
  color: var(--h-fg);
  font-size: 11.5px;
}

.note-input:focus {
  outline: none;
  border-color: var(--h-selection-border);
}

.option-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.option-row-stacked {
  flex-direction: column;
  align-items: stretch;
}

.option-row-stacked :deep(button) {
  white-space: normal;
  text-align: left;
  height: auto;
  min-height: 26px;
  padding: 5px 8px;
  line-height: 1.35;
  justify-content: flex-start;
}

.card-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.subtle-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--h-muted);
  font-size: 11px;
  cursor: pointer;
}

.subtle-link:hover {
  color: var(--h-accent);
}

.resolution-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.resolution-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 3px;
  background: var(--h-selected);
  color: var(--h-green);
  font-size: 11px;
  font-weight: 600;
}

.resolution-note {
  color: var(--h-muted);
  font-size: 11px;
}

.empty-line {
  margin: 24px 0;
  text-align: center;
  color: var(--h-muted);
  font-size: 12px;
}

.list-more-btn {
  align-self: center;
  padding: 4px 10px;
}

.session-divider {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 2px 0;
  color: var(--h-muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

.session-divider::after {
  content: "";
  flex: 1 1 auto;
  height: 1px;
  background: var(--h-border);
}

.session-item {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: var(--h-surface);
}

.session-item:hover {
  background: var(--h-hover);
  border-color: var(--h-border);
}

.status-icon {
  font-size: 13px;
  flex-shrink: 0;
  color: var(--h-muted);
}

.status-pulse {
  animation: factory-pulse 1.6s ease-in-out infinite;
}

.status-spin {
  animation: factory-spin 1s linear infinite;
}

@keyframes factory-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.4;
  }
}

@keyframes factory-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.status-label {
  padding: 0 5px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 600;
  flex-shrink: 0;
}

.status-label-running {
  color: var(--h-accent);
  background: var(--h-selected);
}

.status-label-waiting {
  color: var(--h-warning-fg);
  background: var(--h-warning-bg);
}

.status-label-error {
  color: var(--h-red);
  background: var(--h-error-bg);
}

.role-tag {
  padding: 0 5px;
  border-radius: 3px;
  background: var(--h-selected);
  color: var(--h-muted);
  font-size: 10px;
  font-weight: 600;
  flex-shrink: 0;
}

.role-review {
  color: var(--h-accent);
}

.role-bug {
  color: var(--h-warning-fg);
}

.session-title-btn {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--h-strong);
  font-size: 12px;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.session-right {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.hover-actions {
  display: none;
  align-items: center;
  gap: 4px;
}

.session-item:hover .session-time {
  display: none;
}

.session-item:hover .hover-actions {
  display: inline-flex;
}

.mini-action {
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--h-control-border);
  border-radius: 3px;
  background: var(--h-raised);
  color: var(--h-fg);
  font-size: 10.5px;
  cursor: pointer;
}

.mini-action:hover {
  border-color: var(--h-accent);
  color: var(--h-strong);
}

.open-tab-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 3px;
  background: transparent;
  color: var(--h-muted);
  font-size: 13px;
  cursor: pointer;
}

.open-tab-icon:hover {
  background: var(--h-hover);
  color: var(--h-strong);
}

.orchestrator-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex: 1 1 auto;
  gap: 8px;
  padding: 24px;
}

.orchestrator-error {
  margin: 0;
  color: var(--h-red);
  font-size: 11.5px;
}

@media (max-width: 1024px) {
  .factory-board {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(0, 1fr) minmax(0, 1fr) minmax(240px, 1.2fr);
  }

  .col-resizer {
    display: none;
  }

  .board-col {
    border-right: 0;
    border-bottom: 1px solid var(--h-border);
  }

  .board-col:last-child {
    border-bottom: 0;
  }
}
</style>

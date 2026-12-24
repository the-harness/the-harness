<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: SearchView, SearchWidget, SearchRow
  Adaptation: Left sidebar session search panel adapted for conversation history, layer badges,
  workspace/reasoning/sub-session filters, keyboard result actions, and hit expansion using @harness/session-search.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import {
  SelectContent,
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from "reka-ui";
import { IconButton, SearchInput } from "@harness/ui-components-base";
import { brand } from "@harness/brand";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { useService } from "@harness/ui-di";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiSessionSearchService } from "../ui/index.ts";
import type { MatchRange, SearchHit, SearchLayer, SessionSearchMatch } from "../types.ts";

const searchService = useService(UiSessionSearchService);
const sessionsService = useService(UiSessionManagerService);
const digests = useService(UiSessionDigestService);
const workspaceService = useService(UiWorkspaceManagerService);

const inputEl = ref<InstanceType<typeof SearchInput>>();
const resultsEl = ref<HTMLElement>();
const workspaceTrigger = ref<InstanceType<typeof SelectTrigger>>();
const validationErrorId = useId();

const query = searchService.query;
const matchCase = searchService.matchCase;
const wholeWord = searchService.wholeWord;
const regex = searchService.regex;
const workspaceIds = searchService.workspaceIds;
const includeSubSessions = searchService.includeSubSessions;
const includeReasoning = searchService.includeReasoning;
const detailsShown = searchService.detailsShown;
const searching = searchService.searching;
const searched = searchService.searched;
const error = searchService.error;
const validationError = searchService.validationError;
const results = searchService.results;
const hasMore = searchService.hasMore;
const expandedIds = searchService.expandedSessionIds;
const extraHitsBySession = searchService.extraHitsBySession;

const workspaces = computed(() => {
  const configured = workspaceService.workspaces.value;
  const known = new Set(configured.map((workspace) => workspace.id));
  const missing = [...new Set([
    ...workspaceIds.value,
    ...sessionsService.sessions.value.map((session) => digests.workspaceId(session.id)),
    ...results.value.map((match) => match.workspaceId),
  ])].filter((id) => !known.has(id));
  return [...configured, ...missing.map((id) => ({ id, name: id === "default" ? "Default" : id }))];
});
const workspaceNames = computed(() => {
  const map = new Map<string, string>();
  for (const ws of workspaces.value) map.set(ws.id, ws.name);
  return map;
});

const workspacePickerValue = computed<string[]>({
  get: () => workspaceIds.value.map((id) => `:${id}`),
  set: (values) => {
    workspaceIds.value = values.map((v) => brand<WorkspaceId>(v.slice(1)));
    if (query.value.trim()) searchService.search(true);
  },
});

const workspaceTriggerLabel = computed(() => {
  if (workspaceIds.value.length === 0) return "All Workspaces";
  if (workspaceIds.value.length === 1) {
    return workspaceNames.value.get(workspaceIds.value[0]!) ?? workspaceIds.value[0]!;
  }
  return `${workspaceIds.value.length} workspaces`;
});

const expandedSet = computed(() => new Set(expandedIds.value));

const totalVisibleHits = computed(() => {
  let count = 0;
  for (const match of results.value) {
    const extra = extraHitsBySession.value[match.sessionId]?.hits.length ?? 0;
    count += match.totalHits ?? match.topHits.length + extra;
  }
  return count;
});

const totalHitsIncomplete = computed(() => hasMore.value || results.value.some(
  (match) => match.totalHits === undefined && hasMoreHitsFor(match),
));

const summaryText = computed(() => {
  if (error.value) return error.value;
  if (!query.value.trim()) return "";
  if (searching.value && results.value.length === 0) return "Searching…";
  if (results.value.length === 0 && searched.value) return "No results found.";
  if (results.value.length === 0) return "";
  const convLabel = results.value.length === 1 ? "conversation" : "conversations";
  const hitLabel = totalVisibleHits.value === 1 && !totalHitsIncomplete.value ? "result" : "results";
  return `${totalVisibleHits.value}${totalHitsIncomplete.value ? "+" : ""} ${hitLabel} in ${results.value.length} ${convLabel}${hasMore.value ? "+" : ""}`;
});

function onInput(event: Event): void {
  if ((event as InputEvent).isComposing) return;
  searchService.search(false);
}

function onCompositionEnd(): void {
  searchService.search(false);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") {
    event.preventDefault();
    searchService.search(true);
  } else if (event.key === "Escape") {
    event.preventDefault();
    if (searching.value) {
      searchService.cancel();
    } else if (query.value) {
      searchService.clear();
    }
  }
}

function clearWorkspaceFilter(): void {
  workspacePickerValue.value = [];
  workspaceTrigger.value?.$el.focus();
}

async function loadMoreResults(event: MouseEvent, sessionId?: SessionId): Promise<void> {
  const trigger = event.currentTarget as HTMLButtonElement;
  const container = sessionId ? trigger.closest(".search-session-group") : resultsEl.value;
  const selector = sessionId ? ".search-hit-row" : ".search-result-disclosure";
  const previous = new Set(container?.querySelectorAll(selector));
  const restoreFocus = document.activeElement === trigger;
  if (sessionId) await searchService.loadMoreSessionHits(sessionId);
  else await searchService.loadMore();
  await nextTick();
  if (!restoreFocus || (document.activeElement !== trigger && document.activeElement !== document.body)) return;
  const added = [...container?.querySelectorAll<HTMLElement>(selector) ?? []]
    .find((element) => !previous.has(element));
  const fallback = container?.querySelector<HTMLElement>(".search-result-disclosure") ?? inputEl.value;
  (trigger.isConnected ? trigger : added ?? fallback)?.focus();
}

function toggleMatchCase(): void {
  matchCase.value = !matchCase.value;
  if (query.value.trim()) searchService.search(true);
}

function toggleWholeWord(): void {
  wholeWord.value = !wholeWord.value;
  if (query.value.trim()) searchService.search(true);
}

function toggleRegex(): void {
  regex.value = !regex.value;
  if (query.value.trim()) searchService.search(true);
}

function toggleSubSessions(): void {
  includeSubSessions.value = !includeSubSessions.value;
  if (query.value.trim()) searchService.search(true);
}

function toggleReasoning(): void {
  includeReasoning.value = !includeReasoning.value;
  if (query.value.trim()) searchService.search(true);
}

async function dismissSession(sessionId: SessionId): Promise<void> {
  const index = results.value.findIndex((match) => match.sessionId === sessionId);
  const rows = resultsEl.value?.querySelectorAll<HTMLElement>(".search-session-group");
  const restoreFocus = rows?.[index]?.contains(document.activeElement) ?? false;
  searchService.dismissSession(sessionId);
  if (!restoreFocus) return;
  await nextTick();
  const next = resultsEl.value?.querySelectorAll<HTMLButtonElement>(".search-result-disclosure");
  (next?.[Math.min(index, next.length - 1)] ?? inputEl.value)?.focus();
}

function openSession(sessionId: SessionId): void {
  sessionsService.open(sessionId);
}

function allHitsFor(match: SessionSearchMatch): readonly SearchHit[] {
  const extra = extraHitsBySession.value[match.sessionId]?.hits ?? [];
  return extra.length > 0 ? [...match.topHits, ...extra] : match.topHits;
}

function hasMoreHitsFor(match: SessionSearchMatch): boolean {
  const extraState = extraHitsBySession.value[match.sessionId];
  if (extraState) return extraState.hasMore;
  return match.hasMoreHits;
}

function hitBadgeCount(match: SessionSearchMatch): number {
  const extra = extraHitsBySession.value[match.sessionId]?.hits.length ?? 0;
  return match.totalHits ?? match.topHits.length + extra;
}

function layerLabel(layer: SearchLayer): string {
  switch (layer) {
    case "title":
      return "title";
    case "user":
      return "you";
    case "assistant":
      return "ai";
    case "tool_call":
      return "tool";
    case "tool_result":
      return "out";
    case "reasoning":
      return "think";
  }
}

interface SnippetSegment {
  readonly text: string;
  readonly highlighted: boolean;
}

function splitSnippet(snippet: string, ranges: readonly MatchRange[]): SnippetSegment[] {
  if (ranges.length === 0) return [{ text: snippet, highlighted: false }];
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const segments: SnippetSegment[] = [];
  let cursor = 0;
  for (const r of sorted) {
    const start = Math.max(cursor, Math.min(r.start, snippet.length));
    const end = Math.max(start, Math.min(r.end, snippet.length));
    if (start > cursor) {
      segments.push({ text: snippet.slice(cursor, start), highlighted: false });
    }
    if (end > start) {
      segments.push({ text: snippet.slice(start, end), highlighted: true });
    }
    cursor = end;
  }
  if (cursor < snippet.length) {
    segments.push({ text: snippet.slice(cursor), highlighted: false });
  }
  return segments;
}

const focusRequest = searchService.focusRequest;
let activeFocusSeq = 0;
let inertObserver: MutationObserver | undefined;

function focusInput(): void {
  inputEl.value?.focus();
  inputEl.value?.select();
}

function clearInertObserver(): void {
  inertObserver?.disconnect();
  inertObserver = undefined;
}

function focusWhenReady(el: Element, seq: number): void {
  if (activeFocusSeq !== seq) return;
  clearInertObserver();
  if (!el.isConnected) return;
  const inertHost = el.closest("[inert]");
  if (!inertHost) {
    focusInput();
    return;
  }
  const observer = new MutationObserver(() => focusWhenReady(el, seq));
  inertObserver = observer;
  observer.observe(inertHost, { attributes: true, attributeFilter: ["inert"] });
}

async function applyFocusRequest(request: { readonly seq: number } | undefined): Promise<void> {
  if (!request) return;
  activeFocusSeq = request.seq;
  clearInertObserver();
  if (focusRequest.value === request) {
    focusRequest.value = undefined;
  }
  await nextTick();
  const el = inputEl.value?.$el;
  if (el instanceof Element) {
    focusWhenReady(el, request.seq);
  }
}

watch(
  focusRequest,
  (request) => {
    void applyFocusRequest(request);
  },
  { immediate: true, flush: "post" },
);

onBeforeUnmount(() => {
  activeFocusSeq = -1;
  clearInertObserver();
});

function onResultsScroll(): void {
  const el = resultsEl.value;
  if (!el || !hasMore.value || searching.value) return;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 100) {
    void searchService.loadMore();
  }
}

defineExpose({ focusInput });
</script>

<template>
  <div class="session-search-view">
    <div class="search-widgets-container">
      <SearchInput
        ref="inputEl"
        v-model="query"
        aria-label="Search conversations"
        :aria-invalid="validationError ? 'true' : undefined"
        :aria-describedby="validationError ? validationErrorId : undefined"
        :invalid="!!validationError"
        placeholder="Search"
        @input="onInput"
        @keydown="onKeydown"
        @compositionend="onCompositionEnd"
      >
        <template #actions>
          <div class="search-toggles">
            <button
              type="button"
              class="search-toggle-btn"
              :class="{ active: matchCase }"
              title="Match Case"
              aria-label="Match Case"
              :aria-pressed="matchCase"
              @click="toggleMatchCase"
            >
              <span class="i-codicon-case-sensitive text-[14px]" />
            </button>
            <button
              type="button"
              class="search-toggle-btn"
              :class="{ active: wholeWord }"
              title="Match Whole Word"
              aria-label="Match Whole Word"
              :aria-pressed="wholeWord"
              @click="toggleWholeWord"
            >
              <span class="i-codicon-whole-word text-[14px]" />
            </button>
            <button
              type="button"
              class="search-toggle-btn"
              :class="{ active: regex }"
              title="Use Regular Expression"
              aria-label="Use Regular Expression"
              :aria-pressed="regex"
              @click="toggleRegex"
            >
              <span class="i-codicon-regex text-[14px]" />
            </button>
            <button
              type="button"
              class="search-toggle-btn"
              :class="{ active: detailsShown || workspaceIds.length > 0 || !includeSubSessions || includeReasoning }"
              title="Toggle Search Details"
              aria-label="Toggle Search Details"
              :aria-expanded="detailsShown"
              @click="detailsShown = !detailsShown"
            >
              <span class="i-codicon-filter text-[14px]" />
            </button>
          </div>
        </template>
      </SearchInput>

      <div v-if="validationError" :id="validationErrorId" class="search-validation-error" role="alert">
        {{ validationError }}
      </div>

      <div v-if="detailsShown" class="search-details-panel">
        <div class="search-details-options">
          <label class="search-details-checkbox">
            <input
              type="checkbox"
              :checked="includeSubSessions"
              @change="toggleSubSessions"
            />
            <span>Include Sub-conversations</span>
          </label>
          <label class="search-details-checkbox">
            <input
              type="checkbox"
              :checked="includeReasoning"
              @change="toggleReasoning"
            />
            <span>Include Reasoning</span>
          </label>
        </div>
        <div class="flex items-center justify-between mb-0.5">
          <span class="search-details-label">Workspace</span>
          <button
            v-if="workspaceIds.length > 0"
            type="button"
            class="text-[11px] text-[var(--vscode-textLink-foreground,var(--accent,#007acc))] hover:underline bg-transparent border-0 p-0 cursor-pointer"
            @click="clearWorkspaceFilter"
          >
            Clear
          </button>
        </div>
        <SelectRoot v-model="workspacePickerValue" :multiple="true" :disabled="workspaces.length === 0">
          <SelectTrigger
            ref="workspaceTrigger"
            class="select-box w-full"
            aria-label="Workspace filter"
            :title="workspaceTriggerLabel"
          >
            <SelectValue class="select-box-value" placeholder="All Workspaces">
              {{ workspaceTriggerLabel }}
            </SelectValue>
            <SelectIcon as-child><span class="i-codicon-chevron-down" aria-hidden="true" /></SelectIcon>
          </SelectTrigger>
          <SelectPortal>
            <SelectContent
              class="select-box-popup"
              position="popper"
              align="start"
              aria-label="Workspace filter"
              :disable-outside-pointer-events="false"
              :body-lock="false"
              :side-offset="2"
              :collision-padding="8"
            >
              <SelectViewport class="select-box-options">
                <SelectItem
                  v-for="ws in workspaces"
                  :key="ws.id"
                  class="select-box-option"
                  :value="`:${ws.id}`"
                >
                  <span class="select-box-check" aria-hidden="true">
                    <SelectItemIndicator as-child><span class="i-codicon-check" /></SelectItemIndicator>
                  </span>
                  <SelectItemText class="select-box-label">{{ ws.name }}</SelectItemText>
                </SelectItem>
              </SelectViewport>
            </SelectContent>
          </SelectPortal>
        </SelectRoot>
      </div>

      <div
        class="search-summary"
        :class="{ error: Boolean(error), empty: !summaryText }"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {{ summaryText }}
      </div>
    </div>

    <div class="h-[2px] shrink-0 overflow-hidden">
      <div v-if="searching" class="search-progress-bar h-full w-full" />
    </div>

    <div
      ref="resultsEl"
      class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden"
      @scroll="onResultsScroll"
    >
      <div v-if="!query.trim()" class="search-empty-hint">
        Search across conversation titles, messages, tool calls, and results.
      </div>

      <ul v-else class="search-results-list" aria-label="Conversation search results">
        <li v-for="match in results" :key="match.sessionId" class="search-session-group">
          <div class="search-row">
            <button
              type="button"
              class="search-result-disclosure"
              :aria-label="match.title || 'New conversation'"
              :aria-expanded="expandedSet.has(match.sessionId)"
              @click="searchService.toggleSessionExpanded(match.sessionId)"
              @dblclick="openSession(match.sessionId)"
            >
              <span
                class="shrink-0 w-[16px] h-[16px] flex items-center justify-center mr-0.5 opacity-80"
                :class="expandedSet.has(match.sessionId) ? 'i-codicon-chevron-down' : 'i-codicon-chevron-right'"
              />
              <span class="i-codicon-comment-discussion shrink-0 text-[14px] mr-1.5 opacity-80" />
              <span class="truncate flex-1 text-[13px]">
                {{ match.title || "New conversation" }}
              </span>
              <span
                v-if="workspaceNames.get(match.workspaceId)"
                class="search-ws-label"
              >
                {{ workspaceNames.get(match.workspaceId) }}
              </span>
              <span class="search-count-badge">
                {{ hitBadgeCount(match) }}{{ match.totalHits === undefined && hasMoreHitsFor(match) ? "+" : "" }}
              </span>
            </button>
            <span class="search-row-actions items-center ml-1 shrink-0">
              <IconButton
                icon="i-codicon-go-to-file"
                label="Open Conversation"
                size="sm"
                @click="openSession(match.sessionId)"
              />
              <IconButton
                icon="i-codicon-close"
                label="Dismiss"
                size="sm"
                @click="dismissSession(match.sessionId)"
              />
            </span>
          </div>

          <div v-if="expandedSet.has(match.sessionId)">
            <button
              v-for="hit in allHitsFor(match)"
              :key="`${hit.messageId}:${hit.layer}`"
              class="search-hit-row"
              type="button"
              :title="hit.snippet"
              @click="openSession(match.sessionId)"
            >
              <span class="search-layer-pill">{{ layerLabel(hit.layer) }}</span>
              <span class="truncate text-[12px]">
                <template
                  v-for="(seg, idx) in splitSnippet(hit.snippet, hit.matchRanges)"
                  :key="idx"
                >
                  <span v-if="seg.highlighted" class="search-match-highlight">{{ seg.text }}</span>
                  <span v-else>{{ seg.text }}</span>
                </template>
              </span>
            </button>

            <button
              v-if="hasMoreHitsFor(match)"
              type="button"
              class="search-more-hits-btn"
              :disabled="extraHitsBySession[match.sessionId]?.loading"
              @click.stop="loadMoreResults($event, match.sessionId)"
            >
              {{ extraHitsBySession[match.sessionId]?.loading ? "Loading matches…" : "Show more matches…" }}
            </button>
          </div>
        </li>
      </ul>
      <button
        v-if="hasMore"
        type="button"
        class="search-more-hits-btn"
        :disabled="searching"
        @click="loadMoreResults($event)"
      >
        {{ searching ? "Loading conversations…" : "Show more conversations…" }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.session-search-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  user-select: none;
  font-size: 13px;
  color: var(--vscode-foreground, var(--fg));
}

.search-widgets-container {
  flex-shrink: 0;
  padding: 4px var(--view-gutter-end, 12px) 4px var(--view-gutter-start, 20px);
}

.search-validation-error {
  margin-top: 2px;
  padding: 3px 6px;
  border: 1px solid var(--vscode-inputValidation-errorBorder, #be1100);
  border-radius: 2px;
  background: var(--vscode-inputValidation-errorBackground, #5a1d1d);
  color: var(--vscode-inputValidation-errorForeground, #f48771);
  font-size: 11px;
  line-height: 15px;
  word-break: break-word;
}

.search-toggles {
  display: flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}

.search-toggle-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 3px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--vscode-input-foreground, var(--fg));
  opacity: 0.65;
  cursor: pointer;
}

.search-toggle-btn:hover {
  opacity: 1;
  background: var(--vscode-inputOption-hoverBackground, var(--hover));
}

.search-toggle-btn.active {
  opacity: 1;
  color: var(--vscode-inputOption-activeForeground, var(--fg));
  background: var(--vscode-inputOption-activeBackground, var(--selection));
  border-color: var(--vscode-inputOption-activeBorder, var(--selection-border));
}

.search-details-panel {
  margin-top: 6px;
}

.search-details-options {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-bottom: 6px;
}

.search-details-checkbox {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  line-height: 16px;
  color: var(--vscode-foreground, var(--fg));
  cursor: pointer;
  user-select: none;
}

.search-details-checkbox input {
  margin: 0;
  cursor: pointer;
}

.search-details-label {
  font-size: 11px;
  line-height: 16px;
  color: var(--vscode-descriptionForeground, var(--muted));
}

.select-box {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 26px;
  padding: 3px 7px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
  color: var(--fg);
  font-size: 12px;
  text-align: start;
  cursor: pointer;
}

.select-box[data-state="open"] {
  border-color: var(--selection-border);
}

.select-box:disabled {
  background: var(--surface);
  color: var(--muted);
  opacity: 1;
}

.select-box-value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.select-box-popup) {
  z-index: 1600;
  width: max-content;
  min-width: min(var(--reka-select-trigger-width), var(--reka-select-content-available-width));
  max-width: min(420px, var(--reka-select-content-available-width));
  max-height: min(300px, var(--reka-select-content-available-height));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  background: var(--raised);
  color: var(--fg);
  box-shadow: 0 4px 16px var(--shadow);
}

:global(.select-box-options) {
  min-height: 0;
  padding: 3px;
}

:global(.select-box-option) {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  padding: 3px 6px;
  border-radius: 3px;
  outline: none;
  cursor: pointer;
}

:global(.select-box-option[data-highlighted]) {
  background: var(--menu-selection);
  color: var(--strong);
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

:global(.select-box-check) {
  flex: 0 0 14px;
  min-width: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.search-summary {
  margin-top: 4px;
  font-size: 11px;
  line-height: 16px;
  color: var(--vscode-descriptionForeground, var(--muted));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-summary.empty {
  margin-top: 0;
}

.search-summary.error {
  color: var(--vscode-errorForeground, #f14c4c);
}

.search-empty-hint {
  padding: 6px 12px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--vscode-descriptionForeground, var(--muted));
}

.search-results-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.search-result-disclosure {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
}

.search-result-disclosure,
.search-hit-row {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.search-row {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 22px;
  padding: 0 6px 0 4px;
  cursor: pointer;
}

.search-row-actions {
  display: none;
}

.search-row:hover .search-row-actions,
.search-row:focus-within .search-row-actions {
  display: flex;
}

@media (hover: none) {
  .search-row-actions {
    display: flex;
  }
}

.search-result-disclosure:focus-visible,
.search-hit-row:focus-visible {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}

.search-row:hover,
.search-hit-row:hover {
  background: var(--vscode-list-hoverBackground, var(--hover));
}

.search-ws-label {
  margin-left: 4px;
  font-size: 11px;
  color: var(--vscode-descriptionForeground, var(--muted));
  max-width: 72px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 0;
}

.search-count-badge {
  margin-left: 4px;
  padding: 0 6px;
  height: 16px;
  line-height: 16px;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 500;
  background: var(--vscode-badge-background, var(--badge, rgba(128, 128, 128, 0.2)));
  color: var(--vscode-badge-foreground, var(--fg));
  flex-shrink: 0;
}

.search-hit-row {
  width: 100%;
  display: flex;
  align-items: center;
  height: 22px;
  padding: 0 8px 0 24px;
  cursor: pointer;
}

.search-layer-pill {
  flex-shrink: 0;
  margin-right: 6px;
  padding: 0 4px;
  border-radius: 2px;
  font-size: 10px;
  line-height: 14px;
  text-transform: uppercase;
  background: var(--vscode-badge-background, var(--badge, rgba(128, 128, 128, 0.2)));
  color: var(--vscode-badge-foreground, var(--fg));
  opacity: 0.8;
}

.search-match-highlight {
  background: var(--vscode-editor-findMatchHighlightBackground, rgba(234, 92, 0, 0.28));
  border-radius: 1px;
}

.search-more-hits-btn {
  width: 100%;
  text-align: left;
  padding: 0 8px 0 24px;
  height: 22px;
  font-size: 11px;
  color: var(--vscode-textLink-foreground, var(--accent, #007acc));
  background: transparent;
  border: 0;
  cursor: pointer;
}

.search-more-hits-btn:focus-visible {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}

.search-more-hits-btn:hover {
  text-decoration: underline;
}

.search-progress-bar {
  background: var(--vscode-progressBar-background, #0e70c0);
  animation: search-progress 1.2s ease-in-out infinite;
  transform-origin: left center;
}

@keyframes search-progress {
  0% {
    transform: translateX(-100%) scaleX(0.4);
  }
  50% {
    transform: translateX(25%) scaleX(0.6);
  }
  100% {
    transform: translateX(100%) scaleX(0.4);
  }
}
</style>

<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: InputBox
  Adaptation: Archive filtering with visible input focus and focus recovery after list actions.
-->
<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { Button, IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionArchiveService, type ArchivedSessionView } from "../ui.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";

const archiveService = useService(UiSessionArchiveService);
const workspaceService = useService(UiWorkspaceManagerService);
const notifications = useService(UiNotificationService);

const { items: archived, synced } = archiveService.useArchived();
const filter = ref("");
const filterInput = ref<HTMLInputElement>();
const pending = reactive(new Map<string, "restore" | "delete">());

function workspaceName(id: string): string {
  return workspaceService.getWorkspace(id)?.name ?? (id === "default" ? "Default" : id);
}

function clearFilter(): void {
  filter.value = "";
  filterInput.value?.focus();
}

function restoreFilterFocus(origin: Element | null): void {
  if (document.activeElement === origin || (document.activeElement === document.body && !origin?.isConnected)) {
    filterInput.value?.focus();
  }
}

async function restoreSession(id: string): Promise<void> {
  if (pending.has(id)) return;
  const origin = document.activeElement;
  pending.set(id, "restore");
  try {
    await archiveService.unarchive(id);
    restoreFilterFocus(origin);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Could not restore conversation.");
  } finally {
    pending.delete(id);
  }
}

const byId = computed(() => new Map(archived.value.map((item) => [item.session.id, item])));

const filtered = computed(() => {
  const query = filter.value.trim().toLowerCase();
  if (!query) return archived.value;
  return archived.value.filter(({ session }) => {
    return (
      session.title.toLowerCase().includes(query) ||
      workspaceName(session.workspaceId).toLowerCase().includes(query)
    );
  });
});

interface WorkspaceGroup {
  readonly id: string;
  readonly name: string;
  readonly items: readonly ArchivedSessionView[];
}

const groups = computed<readonly WorkspaceGroup[]>(() => {
  const byWorkspace = new Map<string, ArchivedSessionView[]>();
  for (const entry of filtered.value) {
    const list = byWorkspace.get(entry.session.workspaceId) ?? [];
    list.push(entry);
    byWorkspace.set(entry.session.workspaceId, list);
  }
  const result: WorkspaceGroup[] = [];
  for (const workspace of workspaceService.workspaces.value) {
    const items = byWorkspace.get(workspace.id);
    if (!items?.length) continue;
    byWorkspace.delete(workspace.id);
    result.push({ id: workspace.id, name: workspace.name, items });
  }
  for (const [id, items] of byWorkspace) {
    result.push({ id, name: workspaceName(id), items });
  }
  return result;
});

function formatTimestamp(ms: number): string {
  return new Date(ms).toLocaleString();
}

function parentTitle({ session }: ArchivedSessionView): string | undefined {
  if (!session.parentId) return undefined;
  return byId.value.get(session.parentId)?.session.title;
}

function archivedAncestor({ session }: ArchivedSessionView): ArchivedSessionView | undefined {
  for (let parent = session.parentId; parent; ) {
    const entry = byId.value.get(parent);
    if (!entry) return undefined;
    if (entry.archivedAt !== undefined) return entry;
    parent = entry.session.parentId;
  }
}

async function deleteSession({ session }: ArchivedSessionView): Promise<void> {
  const choice = await notifications.showMessage({
    modal: true,
    severity: "warning",
    message: `Delete “${session.title}”?`,
    detail: "This permanently deletes the conversation and any child conversations.",
    actions: ["Delete", "Cancel"],
    cancelAction: 1,
  });
  if (choice !== 0 || pending.has(session.id)) return;
  const origin = document.activeElement;
  pending.set(session.id, "delete");
  try {
    await archiveService.remove(session.id);
    restoreFilterFocus(origin);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Could not delete conversation.");
  } finally {
    pending.delete(session.id);
  }
}
</script>

<template>
  <div class="archived-sessions-panel">
    <header class="archived-header">
      <div>
        <h3>Archived Conversations</h3>
        <p class="archived-subtitle">
          Archived conversations are excluded from the sidebar. Restore a conversation to resume it.
        </p>
      </div>
      <div class="archived-filter">
        <span class="i-codicon-search" aria-hidden="true" />
        <input
          ref="filterInput"
          v-model="filter"
          type="search"
          aria-label="Filter archived conversations"
          placeholder="Filter archived conversations"
        />
        <IconButton
          v-if="filter"
          label="Clear filter"
          icon="i-codicon-close"
          size="sm"
          @click="clearFilter"
        />
      </div>
    </header>

    <div v-if="!synced" class="archived-empty" role="status">
      Loading archived conversations…
    </div>
    <div v-else-if="!archived.length" class="archived-empty">
      No archived conversations.
    </div>
    <div v-else-if="!groups.length" class="archived-empty">
      No archived conversations match “{{ filter.trim() }}”.
    </div>
    <div v-else class="archived-groups">
      <section v-for="group in groups" :key="group.id" class="archived-group">
        <h4 class="archived-group-title">
          <span class="i-codicon-folder-library" aria-hidden="true" />
          <span>{{ group.name }}</span>
          <span class="archived-group-count">{{ group.items.length }}</span>
        </h4>
        <ul class="archived-list">
          <li v-for="entry in group.items" :key="entry.session.id" class="archived-row" :aria-busy="pending.has(entry.session.id)">
            <div class="archived-row-main">
              <div class="archived-row-title">
                <span>{{ entry.session.title }}</span>
                <span v-if="entry.session.parentId" class="archived-badge">Child</span>
                <span v-if="entry.archivedAt === undefined" class="archived-badge">
                  With parent{{ parentTitle(entry) ? `: ${parentTitle(entry)}` : "" }}
                </span>
              </div>
              <div class="archived-row-meta">
                <span v-if="entry.archivedAt !== undefined">
                  Archived {{ formatTimestamp(entry.archivedAt) }}
                </span>
                <span v-else>
                  Updated {{ formatTimestamp(entry.session.updatedAt) }}
                </span>
              </div>
              <p v-if="entry.archivedAt !== undefined && archivedAncestor(entry)" class="archived-restore-hint">
                Restore “{{ archivedAncestor(entry)!.session.title }}” first.
              </p>
            </div>
            <div class="archived-row-actions">
              <Button
                v-if="entry.archivedAt !== undefined"
                variant="secondary"
                :disabled="pending.has(entry.session.id) || Boolean(archivedAncestor(entry))"
                @click="restoreSession(entry.session.id)"
              >
                {{ pending.get(entry.session.id) === 'restore' ? 'Restoring…' : 'Restore' }}
              </Button>
              <IconButton
                label="Delete permanently"
                :icon="pending.get(entry.session.id) === 'delete' ? 'i-codicon-loading animate-spin' : 'i-codicon-trash'"
                size="sm"
                :disabled="pending.has(entry.session.id)"
                @click="deleteSession(entry)"
              />
            </div>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.archived-sessions-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-top: 12px;
}

.archived-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.archived-header h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--strong);
}

.archived-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--muted);
}

.archived-filter {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 260px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  padding: 4px 8px;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  background: var(--input);
}

.archived-filter:focus-within {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}

.archived-filter input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  font-size: 12px;
  outline: none;
}

.archived-empty {
  padding: 24px 0;
  font-size: 13px;
  color: var(--muted);
}

.archived-groups {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.archived-group-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}

.archived-group-count {
  opacity: 0.75;
}

.archived-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.archived-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 4px;
}

.archived-row-main {
  min-width: 0;
  flex: 1 1 180px;
}

.archived-row-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--strong);
}

.archived-row-title > span,
.archived-group-title > span {
  min-width: 0;
  overflow-wrap: anywhere;
}

.archived-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--hover);
  font-size: 11px;
  font-weight: 400;
  color: var(--muted);
}

.archived-row-meta {
  margin-top: 2px;
  font-size: 11px;
  color: var(--muted);
}

.archived-restore-hint {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--muted);
  overflow-wrap: anywhere;
}

.archived-row-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
}
</style>

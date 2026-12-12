<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: StatusBarEntry, Menu. Adaptation: Conversation activity counts and grouped session rows. -->
<script setup lang="ts">
import {
  RunningSessionStatus,
  UiSessionStatusService,
  WaitingForUserSessionStatus,
} from "@harness/session-status/ui";
import { useService } from "@harness/ui-di";
import { UiSessionsService, type SessionView } from "@harness/ui-sessions";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "reka-ui";
import { computed, nextTick, ref, useId, watch } from "vue";

const statuses = useService(UiSessionStatusService);
const sessions = useService(UiSessionsService);
const workspace = useService(UiWorkspaceService);
const workbench = useService(UiWorkbenchService);
const summaryId = useId();
const trigger = ref<HTMLButtonElement>();

interface ActivityRow {
  readonly session: SessionView;
  readonly detail: string;
}

const groups = computed(() => {
  const blocked: ActivityRow[] = [];
  const running: ActivityRow[] = [];
  const workspaceNames = new Map(workspace.workspaces.value.map(({ id, name }) => [id, name]));
  const active = statuses.active.value;
  for (const session of sessions.sessions.value) {
    const status = active.get(session.id);
    if (!(status instanceof WaitingForUserSessionStatus || status instanceof RunningSessionStatus)) {
      continue;
    }
    const needsInput = status instanceof WaitingForUserSessionStatus;
    const detail = [workspaceNames.get(session.workspaceId), needsInput ? status.reason : status.step]
      .filter(Boolean)
      .join(" · ");
    (needsInput ? blocked : running).push({ session, detail });
  }
  return [
    {
      label: "Needs input",
      summary: `${blocked.length} ${blocked.length === 1 ? "needs" : "need"} input`,
      icon: "i-codicon-comment-unresolved",
      running: false,
      entries: blocked,
    },
    {
      label: "Running",
      summary: `${running.length} running`,
      icon: "i-codicon-loading",
      running: true,
      entries: running,
    },
  ].filter((group) => group.entries.length);
});

watch(groups, async () => {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) return;
  const sessionId = focused.dataset.sessionId;
  const menu = focused.closest<HTMLElement>("[data-conversation-activity]");
  if (!groups.value.length && (focused === trigger.value || menu?.dataset.conversationActivity === summaryId)) {
    await nextTick();
    if (document.activeElement === document.body) document.querySelector<HTMLElement>("footer.statusbar")?.focus();
    return;
  }
  if (!sessionId || !menu || menu.dataset.conversationActivity !== summaryId) return;

  await nextTick();
  if (
    focused.isConnected ||
    document.activeElement !== document.body ||
    !menu.isConnected ||
    menu.dataset.state !== "open"
  ) {
    return;
  }
  const replacement = menu.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(sessionId)}"]`);
  (replacement ?? menu).focus();
});

function openConversation(session: SessionView) {
  workspace.activeWorkspaceId.value = session.workspaceId;
  sessions.hooks.open.run(session, () => {});
}
</script>

<template>
  <DropdownMenuRoot v-if="groups.length" :modal="false">
    <DropdownMenuTrigger as-child>
      <button
        ref="trigger"
        class="statusbar-item conversation-activity-trigger"
        type="button"
        aria-label="Conversation activity"
        :aria-describedby="summaryId"
        title="Conversation activity"
      >
        <span :id="summaryId" class="conversation-activity-summary">
          <span v-for="group in groups" :key="group.label" class="conversation-activity-count">
            <span
              class="statusbar-icon"
              :class="[group.icon, { 'statusbar-icon-spinning': group.running }]"
              aria-hidden="true"
            />
            {{ group.summary }}
          </span>
        </span>
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        :data-conversation-activity="summaryId"
        class="popup-menu conversation-activity-menu"
        side="top"
        align="end"
        :side-offset="4"
        :collision-padding="8"
        aria-label="Conversation activity"
      >
        <template v-for="(group, index) in groups" :key="group.label">
          <DropdownMenuSeparator v-if="index" class="menu-separator" />
          <DropdownMenuGroup :aria-label="group.label">
            <DropdownMenuLabel class="conversation-activity-label">{{ group.label }}</DropdownMenuLabel>
            <DropdownMenuItem
              v-for="entry in group.entries"
              :key="entry.session.id"
              :data-session-id="entry.session.id"
              class="menu-item conversation-activity-item"
              :text-value="entry.session.title"
              :title="[entry.session.title, entry.detail].filter(Boolean).join('\n')"
              @select="openConversation(entry.session)"
            >
              <span
                class="conversation-activity-icon"
                :class="group.icon"
                aria-hidden="true"
              />
              <span class="conversation-activity-title">{{ entry.session.title }}</span>
              <span v-if="entry.detail" class="conversation-activity-detail">{{ entry.detail }}</span>
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>

<style scoped>
.conversation-activity-trigger {
  flex: none;
}

.conversation-activity-summary,
.conversation-activity-count {
  display: inline-flex;
  align-items: center;
}

.conversation-activity-summary {
  gap: 9px;
}

.conversation-activity-count {
  gap: 4px;
}

.conversation-activity-icon {
  color: var(--muted);
  font-size: 16px;
}

.conversation-activity-menu {
  width: max-content;
  min-width: min(300px, calc(100vw - 16px));
  max-width: min(440px, calc(100vw - 16px));
}

.conversation-activity-label {
  padding: 4px 8px 3px;
  color: var(--muted);
  font-size: 11px;
}

.conversation-activity-title,
.conversation-activity-detail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conversation-activity-detail {
  max-width: 51%;
  margin-left: auto;
  color: var(--muted);
  font-size: 11px;
}
</style>

<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: StatusBarEntry, Menu. Adaptation: Conversation activity counts and grouped session rows. -->
<script setup lang="ts">
import { UiGatewayService } from "@harness/gateway/ui";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import {
  RunningSessionStatus,
  UiSessionStatusService,
  WaitingForUserSessionStatus,
} from "@harness/session-status/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiWorkspaceService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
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

const gateway = useOptionalService(UiGatewayService);
const statuses = useService(UiSessionStatusService);
const sessions = useService(UiSessionManagerService);
const digests = useService(UiSessionDigestService);
const titles = useService(UiSessionTitleService);
const workspace = useService(UiWorkspaceService);
const summaryId = useId();
const trigger = ref<HTMLButtonElement>();

interface ActivityRow {
  readonly sessionId: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly title: string;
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
    const workspaceId = digests.workspaceId(session.id);
    const title = titles.title(session.id);
    const detail = [workspaceNames.get(workspaceId), needsInput ? status.reason : status.step]
      .filter(Boolean)
      .join(" · ");
    (needsInput ? blocked : running).push({ sessionId: session.id, workspaceId, title, detail });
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

function openConversation(entry: ActivityRow) {
  workspace.activeWorkspaceId.value = entry.workspaceId;
  sessions.hooks.open.run(entry.sessionId, () => {});
}
</script>

<template>
  <DropdownMenuRoot v-if="(!gateway || gateway.connected.value) && groups.length" :modal="false">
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
              :key="entry.sessionId"
              :data-session-id="entry.sessionId"
              class="menu-item conversation-activity-item"
              :text-value="entry.title"
              :title="[entry.title, entry.detail].filter(Boolean).join('\n')"
              @select="openConversation(entry)"
            >
              <span
                class="conversation-activity-icon"
                :class="group.icon"
                aria-hidden="true"
              />
              <span class="conversation-activity-title">{{ entry.title }}</span>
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

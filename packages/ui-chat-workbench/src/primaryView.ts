import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import type { UiSessionManagerService } from "@harness/session-manager/ui";
import type { UiSessionTitleService } from "@harness/session-title/ui";
import type { PrimaryViewTarget, UiTabsService } from "@harness/ui-tabs";
import { watch } from "vue";
import WorkbenchChatPanel from "./panels/WorkbenchChatPanel.vue";

export function resolveChatPrimaryView(
  target: PrimaryViewTarget | undefined,
  sessions: UiSessionManagerService,
  titles: UiSessionTitleService,
) {
  if (target?.kind !== "session" || !target.id) return undefined;
  const session = sessions.sessions.value.find((item) => item.id === target.id);
  if (!session && sessions.activeId.value !== target.id) return undefined;
  return {
    title: (session && titles.title(session.id)) || "Chat",
    icon: "i-codicon-chat-sparkle",
    component: WorkbenchChatPanel,
    props: { sessionId: brand<SessionId>(target.id) },
  };
}

export function restoreActiveSessionPrimary(
  sessions: UiSessionManagerService,
  tabs: UiTabsService,
): void {
  let initializedFromSession = false;
  watch(
    () => sessions.current.value?.id,
    (id) => {
      if (initializedFromSession || !id || tabs.primaryTarget.value !== undefined) return;
      initializedFromSession = true;
      tabs.primaryTarget.value = { kind: "session", id };
    },
    { immediate: true },
  );
}

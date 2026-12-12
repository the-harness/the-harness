import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import type { UiSessionsService } from "@harness/ui-sessions";
import type { PrimaryTarget, UiWorkbenchService } from "@harness/ui-workbench";
import { watch } from "vue";
import WorkbenchChatPanel from "./panels/WorkbenchChatPanel.vue";

export function resolveChatPrimaryView(
  target: PrimaryTarget | undefined,
  sessions: UiSessionsService,
) {
  if (target?.kind !== "session" || !target.id) return undefined;
  const session = sessions.sessions.value.find((item) => item.id === target.id);
  if (!session && sessions.activeId.value !== target.id) return undefined;
  return {
    title: session?.title || "Chat",
    icon: "i-codicon-chat-sparkle",
    component: WorkbenchChatPanel,
    props: { sessionId: brand<SessionId>(target.id) },
  };
}

export function restoreActiveSessionPrimary(
  sessions: UiSessionsService,
  workbench: UiWorkbenchService,
): void {
  let initializedFromSession = false;
  watch(
    () => sessions.current.value?.id,
    (id) => {
      if (initializedFromSession || !id || workbench.primaryTarget.value !== undefined) return;
      initializedFromSession = true;
      workbench.primaryTarget.value = { kind: "session", id };
    },
    { immediate: true },
  );
}

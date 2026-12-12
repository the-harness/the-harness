import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import { openChatTab } from "@harness/ui-chat-workbench";
import type { UiNotificationService } from "@harness/ui-notifications";
import { SessionOriginField, type UiSessionsService } from "@harness/ui-sessions";
import type { UiTabsService } from "@harness/ui-workbench";
import type { UiInteractionService } from "@harness/user-interaction/ui";
import { onScopeDispose, watch } from "vue";
import { SubagentOrigin } from "../types.ts";

export function watchSubagentInteractionNotifications(
  sessions: UiSessionsService,
  interactions: UiInteractionService,
  notifications: UiNotificationService,
  tabs: UiTabsService,
): void {
  const notified = new Map<SessionId, AbortController>();
  watch(
    () => interactions.active.value,
    (active) => {
      for (const [sessionId, controller] of notified) {
        if (active.has(sessionId)) continue;
        controller.abort();
        notified.delete(sessionId);
      }
      for (const rawSessionId of active.keys()) {
        const sessionId = brand<SessionId>(rawSessionId);
        if (notified.has(sessionId)) continue;
        const session = sessions.sessions.value.find(({ id }) => id === sessionId);
        const origin = session?.digest.get(SessionOriginField);
        if (!(origin instanceof SubagentOrigin)) continue;
        const controller = new AbortController();
        notified.set(sessionId, controller);
        void notifications
          .showMessage(
            {
              message: `Subagent "${origin.name}" needs your input.`,
              severity: "info",
              actions: ["Open"],
            },
            controller.signal,
          )
          .then((action) => {
            if (action === 0) openChatTab(tabs, sessions, { id: sessionId, title: origin.name });
          });
      }
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    for (const controller of notified.values()) controller.abort();
  });
}

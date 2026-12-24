import { brand } from "@harness/brand";
import { SessionOriginField, type UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import type { UiSessionTitleService } from "@harness/session-title/ui";
import { openChatTab } from "@harness/ui-chat-workbench";
import type { UiNotificationService } from "@harness/ui-notifications";
import type { UiTabsService } from "@harness/ui-tabs";
import type { UiInteractionService } from "@harness/user-interaction/ui";
import { onScopeDispose, watch } from "vue";
import { SubagentOrigin } from "../types.ts";

export function watchSubagentInteractionNotifications(
  digests: UiSessionDigestService,
  titles: UiSessionTitleService,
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
        const origin = digests.get(sessionId).get(SessionOriginField);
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
            if (action === 0) openChatTab(tabs, titles, { id: sessionId, title: origin.name });
          });
      }
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    for (const controller of notified.values()) controller.abort();
  });
}

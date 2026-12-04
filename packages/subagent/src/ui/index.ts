import { defineSetup, inject } from "@harness/di";
import { SubagentOrigin } from "../types.ts";
import { ChatMessageSlot } from "@harness/ui-chat-transcript";
import { openChatTab } from "@harness/ui-chat-workbench";
import { UiNotificationService } from "@harness/ui-notifications";
import { SessionOriginField, UiSessionsService } from "@harness/ui-sessions";
import { UiTabsService } from "@harness/ui-workbench";
import { UiInteractionService } from "@harness/user-interaction/ui";
import { onScopeDispose, watch } from "vue";
import AgentMailMessageView from "./AgentMailMessageView.vue";

// Subagents' pending questions surface as notifications, since their sessions are usually not open.
export const useSubagentWorkbench = defineSetup(() => {
  const sessions = inject(UiSessionsService);
  const interactions = inject(UiInteractionService);
  const notifications = inject(UiNotificationService);
  const tabs = inject(UiTabsService);

  ChatMessageSlot.use(AgentMailMessageView);
  sessions.hooks.label.use((meta, next) => meta.get(SessionOriginField) instanceof SubagentOrigin ? "Subagent" : next());

  const notified = new Map<string, AbortController>();
  watch(
    () => interactions.active.value,
    (active) => {
      for (const [sessionId, controller] of notified) {
        if (active.has(sessionId)) continue;
        controller.abort();
        notified.delete(sessionId);
      }
      for (const sessionId of active.keys()) {
        if (notified.has(sessionId)) continue;
        const session = sessions.sessions.value.find(({ id }) => id === sessionId);
        const origin = session?.meta.get(SessionOriginField);
        if (!(origin instanceof SubagentOrigin)) continue;
        const controller = new AbortController();
        notified.set(sessionId, controller);
        void notifications
          .showMessage(
            { message: `Subagent "${origin.name}" needs your input.`, severity: "info", actions: ["Open"] },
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
});

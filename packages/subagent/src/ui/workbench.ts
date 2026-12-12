import { ChatMessageSlot } from "@harness/chat-transcript/ui";
import { defineSetup, inject } from "@harness/di";
import { UiNotificationService } from "@harness/ui-notifications";
import { SessionOriginField, UiSessionsService } from "@harness/ui-sessions";
import { UiTabsService } from "@harness/ui-workbench";
import { UiInteractionService } from "@harness/user-interaction/ui";
import { SubagentOrigin } from "../types.ts";
import { watchSubagentInteractionNotifications } from "./notifications.ts";
import AgentMailMessageView from "./AgentMailMessageView.vue";

export const useSubagentMailMessageView = defineSetup(() => {
  ChatMessageSlot.use(AgentMailMessageView);
});

export const useSubagentSessionLabelHook = defineSetup(() => {
  inject(UiSessionsService).hooks.label.use((digest, next) =>
    digest.get(SessionOriginField) instanceof SubagentOrigin ? "Subagent" : next(),
  );
});

export const useSubagentInteractionNotifications = defineSetup(() => {
  watchSubagentInteractionNotifications(
    inject(UiSessionsService),
    inject(UiInteractionService),
    inject(UiNotificationService),
    inject(UiTabsService),
  );
});

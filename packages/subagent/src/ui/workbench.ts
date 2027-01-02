import { ChatMessageSlot } from "@harness/chat-transcript/ui";
import { defineSetup, inject } from "@harness/di";
import { SessionOriginField, UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiTabsService } from "@harness/ui-tabs";
import { UiInteractionService } from "@harness/user-interaction/ui";
import { SubagentOrigin } from "../types.ts";
import { watchSubagentInteractionNotifications } from "./notifications.ts";
import AgentMailMessageView from "./AgentMailMessageView.vue";

export const useSubagentMailMessageView = defineSetup(() => {
  ChatMessageSlot.use(AgentMailMessageView);
});

export const useSubagentSessionLabelHook = defineSetup(() => {
  inject(UiSessionDigestService).hooks.label.use((digest, next) =>
    digest.get(SessionOriginField) instanceof SubagentOrigin ? "Subagent" : next(),
  );
});

export const useSubagentInteractionNotifications = defineSetup(() => {
  watchSubagentInteractionNotifications(
    inject(UiSessionDigestService),
    inject(UiSessionTitleService),
    inject(UiInteractionService),
    inject(UiNotificationService),
    inject(UiTabsService),
  );
});

import type { SessionId } from "@harness/session-manager/types";
import type { UiSessionManagerService } from "@harness/session-manager/ui";
import type { UiSessionTitleService } from "@harness/session-title/ui";
import { TabDescriptor, type UiTabsService } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { watch } from "vue";
import { ChatTabDescriptor } from "./tabs/ChatTab.ts";

@variant("core:web:welcome-tab")
export class WelcomeTabDescriptor extends TabDescriptor.withFields({}) {
  get key(): string {
    return "welcome";
  }

  get defaultTitle(): string {
    return "Welcome";
  }
}

export function restoreActiveSessionPrimary(
  sessions: UiSessionManagerService,
  titles: UiSessionTitleService | undefined,
  tabs: UiTabsService,
): void {
  let initializedFromSession = false;
  watch(
    () => sessions.activeId.value,
    (id) => {
      const current = tabs.get("primary")?.descriptor;
      if (
        initializedFromSession ||
        !id ||
        (current !== undefined && !(current instanceof WelcomeTabDescriptor))
      ) {
        return;
      }
      initializedFromSession = true;
      tabs.openPrimary(
        "primary",
        ChatTabDescriptor.create({
          sessionId: id,
          title: titles?.title(id) || "Chat",
        }),
      );
    },
    { immediate: true },
  );
}

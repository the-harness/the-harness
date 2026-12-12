import type { SessionId } from "@harness/session-manager/types";
import type { UiSessionsService } from "@harness/ui-sessions";
import {
  TabDescriptor,
  type OpenTabOptions,
  type UiTabsService,
} from "@harness/ui-workbench";
import { variant } from "@harness/variants";
import { watch } from "vue";

@variant("core:web:chat-tab")
export class ChatTabDescriptor extends TabDescriptor {
  declare readonly sessionId: SessionId;
  declare readonly title?: string;
  declare readonly sidechat?: boolean;

  get key(): string {
    return `chat:${this.sessionId}`;
  }

  get defaultTitle(): string {
    return this.title ?? "Chat";
  }
}

export function openChatTab(
  tabs: UiTabsService,
  rootSessions: UiSessionsService,
  session: { id: SessionId; title?: string; sidechat?: boolean },
  options: OpenTabOptions = { groupId: tabs.primaryGroupId.value },
): void {
  const tab = tabs.open(
    ChatTabDescriptor.create({
      sessionId: session.id,
      title: session.title,
      sidechat: session.sidechat,
    }),
    options,
  );
  tabs.runOnce(tab, "chat", () => {
    watch(
      () => rootSessions.sessions.value.find((item) => item.id === session.id)?.title,
      (title) => {
        if (title) tab.title = title;
      },
      { immediate: true },
    );
  });
}

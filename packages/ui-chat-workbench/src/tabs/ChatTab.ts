import type { SessionId } from "@harness/session-manager/types";
import type { UiSessionTitleService } from "@harness/session-title/ui";
import { TabDescriptor, type OpenTabOptions, type UiTabsService } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { watch } from "vue";
import { z } from "zod";

@variant("core:web:chat-tab")
export class ChatTabDescriptor extends TabDescriptor.withFields({
  sessionId: z.custom<SessionId>((v) => typeof v === "string"),
  title: z.string().optional(),
  sidechat: z.boolean().optional(),
}) {

  get key(): string {
    return `chat:${this.sessionId}`;
  }

  get defaultTitle(): string {
    return this.title ?? "Chat";
  }
}

export function openChatTab(
  tabs: UiTabsService,
  titles: UiSessionTitleService,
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
      () => titles.title(session.id),
      (title) => {
        if (title) tab.title = title;
      },
      { immediate: true },
    );
  });
}

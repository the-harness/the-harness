import { inject } from "@harness/di";
import { AssistantMessage, extractText, type Message } from "@harness/llm";
import { SidechatOrigin } from "@harness/sidechat/types";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { getDraftText, withDraftText } from "@harness/ui-composer";
import { ChatTabDescriptor } from "@harness/ui-chat-workbench";
import { SessionOriginField, UiSessionsService } from "@harness/ui-sessions";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";

function isFillableAssistantMessage(
  message: Message,
  isStreaming: (message: Message) => boolean,
): message is AssistantMessage {
  return message instanceof AssistantMessage && !isStreaming(message) && extractText(message.content).trim().length > 0;
}

export class UiSidechatFillService {
  private readonly sessions = inject(UiSessionsService);
  private readonly chatManager = inject(UiChatManagerService);
  private readonly tabs = inject(UiTabsService);
  private readonly workbench = inject(UiWorkbenchService);

  getParentSessionId(sessionId: string): string | undefined {
    const session = this.sessions.sessions.value.find((item) => item.id === sessionId);
    if (!session?.parentId) return undefined;
    if (!(session.meta.get(SessionOriginField) instanceof SidechatOrigin)) return undefined;
    return session.parentId;
  }

  getLastAssistantText(sessionId: string): string | undefined {
    const transcript = this.chatManager.transcript(sessionId);
    const messages = transcript.messages.value;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (isFillableAssistantMessage(message, (item) => transcript.isStreaming(item))) {
        return extractText(message.content);
      }
    }
    return undefined;
  }

  canFill(sessionId: string, message: AssistantMessage): boolean {
    const transcript = this.chatManager.transcript(sessionId);
    if (!isFillableAssistantMessage(message, (item) => transcript.isStreaming(item))) return false;
    if (!this.getParentSessionId(sessionId)) return false;
    const messages = transcript.messages.value;
    for (let i = messages.length - 1; i >= 0; i--) {
      const candidate = messages[i]!;
      if (isFillableAssistantMessage(candidate, (item) => transcript.isStreaming(item))) {
        return candidate.id === message.id;
      }
    }
    return false;
  }

  fillToParent(sessionId: string): boolean {
    const parentId = this.getParentSessionId(sessionId);
    if (!parentId) return false;
    const text = this.getLastAssistantText(sessionId);
    if (!text) return false;

    const parentComposer = this.chatManager.composer(parentId);
    const blocks = parentComposer.draft.value;
    const existing = getDraftText(blocks);
    const nextText = existing.length === 0
      ? text
      : existing.endsWith("\n")
        ? `${existing}${text}`
        : `${existing}\n\n${text}`;
    parentComposer.draft.value = withDraftText(blocks, nextText);

    this.focusParentSession(parentId);
    return true;
  }

  private focusParentSession(parentId: string): void {
    const parentTab = [...this.tabs.tabs.values()].find(
      ({ descriptor }) => descriptor instanceof ChatTabDescriptor && descriptor.sessionId === parentId,
    );
    if (parentTab) {
      this.tabs.reveal(parentTab.tabId);
    } else {
      this.sessions.activeId.value = parentId;
      this.workbench.openPrimary("session", parentId);
    }
  }
}

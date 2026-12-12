import { inject, optionalInject } from "@harness/di";
import { AssistantMessage, extractText, type Message } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { SidechatOrigin } from "@harness/sidechat/types";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { getDraftText, UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { ChatTabDescriptor } from "@harness/ui-chat-workbench";
import { SessionOriginField, UiSessionsService } from "@harness/ui-sessions";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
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
  private readonly launcher = optionalInject(UiSessionLauncherService);

  getParentSessionId(sessionId: SessionId): SessionId | undefined {
    const session = this.sessions.sessions.value.find((item) => item.id === sessionId);
    if (!session?.parentId) return undefined;
    if (!(session.digest.get(SessionOriginField) instanceof SidechatOrigin)) return undefined;
    return session.parentId;
  }

  getLastAssistantText(sessionId: SessionId): string | undefined {
    const transcript = this.chatManager.scope(sessionId).get(UiChatTranscriptService);
    const messages = transcript.messages.value;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (isFillableAssistantMessage(message, (item) => transcript.isStreaming(item))) {
        return extractText(message.content);
      }
    }
    return undefined;
  }

  canFill(sessionId: SessionId, message: AssistantMessage): boolean {
    const transcript = this.chatManager.scope(sessionId).get(UiChatTranscriptService);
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

  fillToParent(sessionId: SessionId): boolean {
    const parentId = this.getParentSessionId(sessionId);
    if (!parentId) return false;
    const text = this.getLastAssistantText(sessionId);
    if (!text) return false;

    const parentComposer = this.chatManager.scope(parentId).get(UiComposerService);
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

  private focusParentSession(parentId: SessionId): void {
    const parentTab = [...this.tabs.tabs.values()].find(
      ({ descriptor }) => descriptor instanceof ChatTabDescriptor && descriptor.sessionId === parentId,
    );
    if (parentTab) {
      this.tabs.reveal(parentTab.tabId);
    } else {
      const openDefault = () => {
        this.sessions.activeId.value = parentId;
        this.workbench.openPrimary("session", parentId);
        this.sessions.whenCurrent(parentId, () => {
          if (this.workbench.primaryTarget.value?.id === parentId) {
            this.launcher?.primaryChat.value?.focus({ atEnd: true });
          }
        });
        return true;
      };
      const parent = this.sessions.sessions.value.find((item) => item.id === parentId);
      if (parent) this.sessions.hooks.open.run(parent, openDefault);
      else openDefault();
    }
  }
}

import { inject, optionalInject } from "@harness/di";
import { AssistantMessage, extractText, TextBlock, type Message } from "@harness/llm";
import { SessionOriginField, UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { SidechatOrigin } from "@harness/sidechat/types";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { UiComposerService } from "@harness/chat-composer/ui";
import { ChatTabDescriptor } from "@harness/ui-chat-workbench";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiTabsService } from "@harness/ui-tabs";
import { nextTick } from "vue";

function isFillableAssistantMessage(message: Message): message is AssistantMessage {
  return message instanceof AssistantMessage && extractText(message.content).trim().length > 0;
}

export class UiSidechatFillService {
  private readonly sessions = inject(UiSessionManagerService);
  private readonly digests = inject(UiSessionDigestService);
  private readonly chatManager = inject(UiChatManagerService);
  private readonly tabs = inject(UiTabsService);
  private readonly launcher = optionalInject(UiSessionLauncherService);

  getParentSessionId(sessionId: SessionId): SessionId | undefined {
    const parentId = this.digests.parentId(sessionId);
    if (!parentId) return undefined;
    if (!(this.digests.get(sessionId).get(SessionOriginField) instanceof SidechatOrigin)) return undefined;
    return parentId;
  }

  getLastAssistantText(sessionId: SessionId): string | undefined {
    const transcript = this.chatManager.scope(sessionId).getOptional(UiChatTranscriptService);
    if (!transcript) return undefined;
    const messages = transcript.messages.value;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (isFillableAssistantMessage(message)) {
        return extractText(message.content);
      }
    }
    return undefined;
  }

  canFill(sessionId: SessionId, message: AssistantMessage): boolean {
    const transcript = this.chatManager.scope(sessionId).getOptional(UiChatTranscriptService);
    if (!transcript) return false;
    if (!isFillableAssistantMessage(message)) return false;
    if (!this.getParentSessionId(sessionId)) return false;
    const messages = transcript.messages.value;
    for (let i = messages.length - 1; i >= 0; i--) {
      const candidate = messages[i]!;
      if (isFillableAssistantMessage(candidate)) {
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
    const inline = blocks.filter((block) => block instanceof TextBlock);
    const attachments = blocks.filter((block) => !(block instanceof TextBlock));
    const existing = extractText(inline);
    const appended =
      existing.length === 0
        ? [TextBlock.create({ text })]
        : [
            ...inline,
            TextBlock.create({ text: existing.endsWith("\n") ? text : `\n\n${text}` }),
          ];
    parentComposer.draft.value = [...appended, ...attachments];

    this.focusParentSession(parentId);
    return true;
  }

  private focusParentSession(parentId: SessionId): void {
    const parentTab = [...this.tabs.tabs.values()].find(
      ({ descriptor }) => descriptor instanceof ChatTabDescriptor && descriptor.sessionId === parentId,
    );
    if (parentTab) {
      this.tabs.reveal(parentTab.tabId);
      if (parentTab.primary) {
        void nextTick(() => {
          this.launcher?.primaryChat.value?.focus({ atEnd: true });
        });
      }
    } else {
      this.sessions.open(parentId);
      void nextTick(() => {
        const descriptor = this.tabs.get("primary")?.descriptor;
        if (descriptor instanceof ChatTabDescriptor && descriptor.sessionId === parentId) {
          this.launcher?.primaryChat.value?.focus({ atEnd: true });
        }
      });
    }
  }
}

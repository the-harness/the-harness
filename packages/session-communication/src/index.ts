import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import type { Message } from "@harness/llm";
import { SessionDraftService } from "@harness/session-draft";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SessionRuntimeManager } from "@harness/session-runtime";

export class SessionCommunication {
  private readonly sessions = inject(SessionManager);
  private readonly drafts = optionalInject(SessionDraftService);
  private readonly runtimes = inject(SessionRuntimeManager);

  async send(
    targetId: string,
    messages: readonly Message[],
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    if (messages.length === 0) return;

    const targetSessionId = brand<SessionId>(targetId);
    if (!(await this.sessions.exists(targetSessionId)) || this.drafts?.isDraft(targetSessionId)) {
      throw new Error(`Session '${targetId}' is not available`);
    }
    using lease = await this.runtimes.acquire(targetSessionId);
    signal?.throwIfAborted();

    const context = lease.scope.getOptional(Context);
    const control = lease.scope.getOptional(ChatControlService);
    if (!context || !control) {
      throw new Error(`Session '${targetId}' is not available`);
    }

    context.pending.push(...messages);
    if (messages.some((message) => message.triggersStep)) {
      control.resume();
    }
  }
}

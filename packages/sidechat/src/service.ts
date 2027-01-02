import { brand } from "@harness/brand";
import { inject } from "@harness/di";
import { DeveloperMessage, TextBlock, type MessageId } from "@harness/llm";
import { SessionForkService } from "@harness/session-fork";
import { SessionOriginField } from "@harness/session-digest/types";
import type { SessionId } from "@harness/session-manager/types";
import { SidechatOrigin, type CreateSidechatOptions } from "./types.ts";

export class SidechatService {
  private readonly sessionFork = inject(SessionForkService);

  create(options: CreateSidechatOptions = {}): Promise<SessionId> {
    return this.sessionFork.fork({
      ...options,
      inheritTitle: false,
      beforeCreate: (digest, target) => {
        digest.set(
          SessionOriginField,
          SidechatOrigin.create({
            forkIndex: target.index,
            beforeMessageId: options.beforeMessageId,
            afterMessageId: options.afterMessageId,
          }),
        );
      },
    });
  }
}

export function createSidechatInstructionMessage(sessionId: SessionId): DeveloperMessage {
  return DeveloperMessage.create({
    id: brand<MessageId>(`sidechat-boundary:${sessionId}`),
    content: [
      TextBlock.create({
        text: "You are in a side chat. Take care to avoid interfering with the main conversation or disrupting its work in the shared workspace.",
      }),
    ],
  });
}

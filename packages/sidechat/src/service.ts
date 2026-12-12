import { SupplementaryField } from "@harness/agent-loop";
import { inject } from "@harness/di";
import { DeveloperMessage, MessageMeta, TextBlock } from "@harness/llm";
import { SessionForkService } from "@harness/session-fork";
import { SessionOriginField } from "@harness/session-digest/types";
import { SidechatOrigin, type CreateSidechatOptions } from "./types.ts";

export class SidechatService {
  private readonly sessionFork = inject(SessionForkService);

  create(options: CreateSidechatOptions = {}): Promise<string> {
    return this.sessionFork.fork({
      ...options,
      inheritTitle: false,
      beforeCreate: (digest, target) => {
        digest.set(
          SessionOriginField,
          SidechatOrigin.create({
            forkCursor: target.cursor,
            beforeMessageId: options.beforeMessageId,
            afterMessageId: options.afterMessageId,
          }),
        );
      },
    });
  }
}

export function createSidechatInstructionMessage(sessionId: string): DeveloperMessage {
  return DeveloperMessage.create({
    id: `sidechat-boundary:${sessionId}`,
    content: [
      TextBlock.create({
        text: "You are in a side chat. Take care to avoid interfering with the main conversation or disrupting its work in the shared workspace.",
      }),
    ],
    meta: new MessageMeta().set(SupplementaryField, true),
  });
}

import type { MessageId } from "@harness/llm";
import { SessionOrigin } from "@harness/session-digest/types";
import { variant } from "@harness/variants";

@variant("core:session-fork:origin")
export class ForkOrigin extends SessionOrigin {
  declare readonly forkIndex: number;
  declare readonly beforeMessageId?: MessageId;
  declare readonly afterMessageId?: MessageId;
}

export interface SessionForkOptions {
  readonly beforeMessageId?: MessageId;
  readonly afterMessageId?: MessageId;
}

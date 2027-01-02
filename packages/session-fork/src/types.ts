import type { MessageId } from "@harness/llm";
import { SessionOrigin } from "@harness/session-digest/types";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("core:session-fork:origin")
export class ForkOrigin extends SessionOrigin.withFields({
  forkIndex: z.number(),
  beforeMessageId: z.custom<MessageId>((v) => typeof v === "string").optional(),
  afterMessageId: z.custom<MessageId>((v) => typeof v === "string").optional(),
}) {}

export interface SessionForkOptions {
  readonly beforeMessageId?: MessageId;
  readonly afterMessageId?: MessageId;
}

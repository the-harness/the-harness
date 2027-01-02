import type { MessageId } from "@harness/llm";
import { SessionOrigin } from "@harness/session-digest/types";
import { BuiltinSlashCommand } from "@harness/slash-commands";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("core:sidechat:origin")
export class SidechatOrigin extends SessionOrigin.withFields({
  forkIndex: z.number(),
  beforeMessageId: z.custom<MessageId>((v) => typeof v === "string").optional(),
  afterMessageId: z.custom<MessageId>((v) => typeof v === "string").optional(),
}) {}

@variant("core:sidechat:slash-command")
export class SidechatCommand extends BuiltinSlashCommand.withFields({
  name: z.string().default("side"),
  description: z.string().default("Open a side chat from this conversation"),
}) {}

export interface CreateSidechatOptions {
  readonly beforeMessageId?: MessageId;
  readonly afterMessageId?: MessageId;
}

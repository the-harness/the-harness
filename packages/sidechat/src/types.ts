import type { MessageId } from "@harness/llm";
import { SessionOrigin } from "@harness/session-digest/types";
import { BuiltinSlashCommand } from "@harness/slash-commands";
import { variant } from "@harness/variants";

@variant("core:sidechat:origin")
export class SidechatOrigin extends SessionOrigin {
  declare readonly forkIndex: number;
  declare readonly beforeMessageId?: MessageId;
  declare readonly afterMessageId?: MessageId;
}

@variant("core:sidechat:slash-command")
export class SidechatCommand extends BuiltinSlashCommand {
  override readonly name = "side";
  override readonly description = "Open a side chat from this conversation";
}

export interface CreateSidechatOptions {
  readonly beforeMessageId?: MessageId;
  readonly afterMessageId?: MessageId;
}

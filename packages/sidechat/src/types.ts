import type { ContextCursor } from "@harness/context";
import { SessionOrigin } from "@harness/session-catalog/types";
import { BuiltinSlashCommand } from "@harness/slash-commands";
import { variant } from "@harness/variants";

@variant("core:sidechat:origin")
export class SidechatOrigin extends SessionOrigin {
  declare readonly forkCursor: ContextCursor;
  declare readonly beforeMessageId?: string;
  declare readonly afterMessageId?: string;
}

@variant("core:sidechat:slash-command")
export class SidechatCommand extends BuiltinSlashCommand {
  override readonly name = "side";
  override readonly description = "Open a side chat from this conversation";
}

export interface CreateSidechatOptions {
  readonly beforeMessageId?: string;
  readonly afterMessageId?: string;
}

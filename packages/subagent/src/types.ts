import { ContentMessage } from "@harness/llm";
import { SessionOrigin } from "@harness/session-digest/types";
import { variant } from "@harness/variants";

@variant("core:subagent:origin")
export class SubagentOrigin extends SessionOrigin {
  declare readonly name: string;
  declare readonly description?: string;
}

@variant("core:subagent:mail")
export class AgentMailMessage extends ContentMessage {
  declare readonly kind: string;
  declare readonly sender: string;
  declare readonly recipient: string;
  override readonly triggersStep: boolean = true;
}

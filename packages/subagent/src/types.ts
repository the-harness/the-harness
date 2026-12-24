import { ContentMessage } from "@harness/llm";
import { SessionOrigin } from "@harness/session-digest/types";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

@variant("core:subagent:origin")
export class SubagentOrigin extends SessionOrigin {
  declare readonly name: string;
  declare readonly description?: string;

  override inheritsParentAccess(): boolean {
    return !ExtensibleVariants.isFallback(this);
  }
}

@variant("core:subagent:mail")
export class AgentMailMessage extends ContentMessage.withFields({
  kind: z.string(),
  sender: z.string(),
  recipient: z.string(),
  triggersStep: z.boolean().default(true),
}) {}

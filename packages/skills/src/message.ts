import { UserMessage } from "@harness/llm";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("core:skills:message")
export class SkillMessage extends UserMessage.withFields({
  name: z.string(),
  args: z.string().optional(),
  triggersStep: z.boolean().default(false),
}) {}

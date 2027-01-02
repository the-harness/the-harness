import { LlmUsage, UserMessage } from "@harness/llm";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("core:kimi-compaction:summary")
export class KimiCompactionSummaryMessage extends UserMessage.withFields({
  from: z.number(),
  to: z.number(),
  summary: z.string().optional(),
  usage: z.instanceof(LlmUsage).optional(),
}) {}

@variant("core:kimi-compaction:continuation")
export class KimiCompactionContinuationMessage extends UserMessage {}

@variant("core:kimi-compaction:elision")
export class KimiCompactionElisionMessage extends UserMessage {}

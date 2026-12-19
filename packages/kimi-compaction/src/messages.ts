import { UserMessage, type LlmUsage } from "@harness/llm";
import { variant } from "@harness/variants";

@variant("core:kimi-compaction:summary")
export class KimiCompactionSummaryMessage extends UserMessage {
  declare readonly from: number;
  declare readonly to: number;
  declare readonly summary?: string;
  declare readonly usage?: LlmUsage;
}

@variant("core:kimi-compaction:continuation")
export class KimiCompactionContinuationMessage extends UserMessage {}

@variant("core:kimi-compaction:elision")
export class KimiCompactionElisionMessage extends UserMessage {}

import { ExtensibleVariants, variant } from "@harness/variants";
import type {
  ContentBlock,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  ToolCallId,
} from "./message.ts";
import type { LlmResponse, LlmUsage } from "./types.ts";

export abstract class LlmChunk extends ExtensibleVariants {}

@variant("core:llm:chunk-stream-start")
export class StreamStartChunk extends LlmChunk {}

@variant("core:llm:chunk-stream-retry")
export class StreamRetryChunk extends LlmChunk {
  declare readonly attempt: number;
  declare readonly maxRetries: number;
  declare readonly delayMs: number;
  declare readonly message: string;
}

@variant("core:llm:chunk-stream-attempt-usage")
export class StreamAttemptUsageChunk extends LlmChunk {
  declare readonly usage: LlmUsage;
  declare readonly attempt: number;
}

@variant("core:llm:chunk-stream-finish")
export class StreamFinishChunk extends LlmChunk {
  declare readonly response: LlmResponse;
}

export abstract class BlockChunk extends LlmChunk {
  declare readonly index: number;
}

export abstract class BlockStartChunk extends BlockChunk {}

export abstract class BlockDeltaChunk extends BlockChunk {}

export abstract class BlockEndChunk extends BlockChunk {
  declare readonly block: ContentBlock;
}

@variant("core:llm:chunk-text-start")
export class TextStartChunk extends BlockStartChunk {}

@variant("core:llm:chunk-text-delta")
export class TextDeltaChunk extends BlockDeltaChunk {
  declare readonly delta: string;
}

@variant("core:llm:chunk-text-end")
export class TextEndChunk extends BlockEndChunk {
  declare readonly block: TextBlock;
}

@variant("core:llm:chunk-thinking-start")
export class ThinkingStartChunk extends BlockStartChunk {}

@variant("core:llm:chunk-thinking-delta")
export class ThinkingDeltaChunk extends BlockDeltaChunk {
  declare readonly delta: string;
}

@variant("core:llm:chunk-thinking-end")
export class ThinkingEndChunk extends BlockEndChunk {
  declare readonly block: ThinkingBlock;
}

@variant("core:llm:chunk-tool-call-start")
export class ToolCallStartChunk extends BlockStartChunk {
  declare readonly id: ToolCallId;
  declare readonly name: string;
}

@variant("core:llm:chunk-tool-call-delta")
export class ToolCallDeltaChunk extends BlockDeltaChunk {
  declare readonly delta: string;
}

@variant("core:llm:chunk-tool-call-end")
export class ToolCallEndChunk extends BlockEndChunk {
  declare readonly block: ToolCallBlock;
}

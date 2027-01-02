import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";
import {
  ContentBlock,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  type ToolCallId,
} from "./message.ts";
import { type LlmResponse, LlmUsage } from "./types.ts";

export abstract class LlmChunk extends ExtensibleVariants {}

@variant("core:llm:chunk-stream-start")
export class StreamStartChunk extends LlmChunk {}

@variant("core:llm:chunk-stream-retry")
export class StreamRetryChunk extends LlmChunk.withFields({
  attempt: z.number(),
  maxRetries: z.number(),
  delayMs: z.number(),
  message: z.string(),
}) {}

@variant("core:llm:chunk-stream-attempt-usage")
export class StreamAttemptUsageChunk extends LlmChunk.withFields({
  usage: LlmUsage.schema(),
  attempt: z.number(),
}) {}

@variant("core:llm:chunk-stream-finish")
export class StreamFinishChunk extends LlmChunk.withFields({
  response: z.custom<LlmResponse>((v) => typeof v === "object" && v !== null),
}) {}

export abstract class BlockChunk extends LlmChunk.withFields({
  index: z.number(),
}) {}

export abstract class BlockStartChunk extends BlockChunk {}

export abstract class BlockDeltaChunk extends BlockChunk {}

export abstract class BlockEndChunk extends BlockChunk.withFields({
  block: ContentBlock.schema(),
}) {}

@variant("core:llm:chunk-text-start")
export class TextStartChunk extends BlockStartChunk {}

@variant("core:llm:chunk-text-delta")
export class TextDeltaChunk extends BlockDeltaChunk.withFields({
  delta: z.string(),
}) {}

@variant("core:llm:chunk-text-end")
export class TextEndChunk extends BlockEndChunk.withFields({
  block: TextBlock.schema(),
}) {}

@variant("core:llm:chunk-thinking-start")
export class ThinkingStartChunk extends BlockStartChunk {}

@variant("core:llm:chunk-thinking-delta")
export class ThinkingDeltaChunk extends BlockDeltaChunk.withFields({
  delta: z.string(),
}) {}

@variant("core:llm:chunk-thinking-end")
export class ThinkingEndChunk extends BlockEndChunk.withFields({
  block: ThinkingBlock.schema(),
}) {}

@variant("core:llm:chunk-tool-call-start")
export class ToolCallStartChunk extends BlockStartChunk.withFields({
  id: z.custom<ToolCallId>((v) => typeof v === "string"),
  name: z.string(),
}) {}

@variant("core:llm:chunk-tool-call-delta")
export class ToolCallDeltaChunk extends BlockDeltaChunk.withFields({
  delta: z.string(),
}) {}

@variant("core:llm:chunk-tool-call-end")
export class ToolCallEndChunk extends BlockEndChunk.withFields({
  block: ToolCallBlock.schema(),
}) {}

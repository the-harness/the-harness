import { ExtensibleFields, ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";
import type { LlmChunk } from "./chunk.ts";
import { type AssistantMessage, type Message, MessageMeta } from "./message.ts";

export abstract class ToolDeclaration extends ExtensibleVariants {
  declare readonly name: string;
  declare readonly description: string;
}

export interface ToolGrammar {
  readonly syntax: string;
  readonly definition: string;
}

@variant("core:llm:tool:function")
export class FunctionToolDeclaration extends ToolDeclaration {
  declare readonly parameters: Record<string, unknown>;
}

@variant("core:llm:tool:freeform")
export class FreeformToolDeclaration extends ToolDeclaration {
  declare readonly grammar?: ToolGrammar;
}

export interface LlmRequest {
  readonly messages: readonly Message[];
  readonly signal?: AbortSignal;
}

// Extensible: core and provider packages attach usage metrics via LlmUsage.defineField(...).
export class LlmUsage extends ExtensibleFields {}

export const InputTokensField = LlmUsage.defineField("core:llm:input-tokens", z.number());
export const OutputTokensField = LlmUsage.defineField("core:llm:output-tokens", z.number());
export const CacheReadTokensField = LlmUsage.defineField("core:llm:cache-read-tokens", z.number());
export const CacheWriteTokensField = LlmUsage.defineField("core:llm:cache-write-tokens", z.number());
export const ReasoningTokensField = LlmUsage.defineField("core:llm:reasoning-tokens", z.number());

export interface LlmErrorRetryOptions {
  readonly afterMs?: number;
}

export abstract class LlmErrorInfo extends ExtensibleVariants<{
  readonly message?: string;
  readonly retry?: LlmErrorRetryOptions;
}> {
  readonly message: string = "LLM request failed.";
  readonly retry: LlmErrorRetryOptions | undefined = undefined;

  static from(error: unknown): LlmErrorInfo {
    if (error instanceof LlmError) return error.info;
    if (error instanceof LlmErrorInfo) return error;
    return UnknownErrorInfo.create({
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

@variant("core:llm:error-max-tokens")
export class MaxTokensErrorInfo extends LlmErrorInfo {
  override readonly message: string = "Model stopped after reaching max_tokens.";
}

@variant("core:llm:error-aborted")
export class AbortedErrorInfo extends LlmErrorInfo {
  override readonly message: string = "Model request was aborted.";
}

@variant("core:llm:error-context-overflow")
export class ContextOverflowErrorInfo extends LlmErrorInfo {
  override readonly message: string = "Context length exceeded.";
}

@variant("core:llm:error-image-payload")
export class ImagePayloadErrorInfo extends LlmErrorInfo {
  declare readonly requestBytes: number;
  declare readonly targetBytes: number;
}

@variant("core:llm:error-unknown")
export class UnknownErrorInfo extends LlmErrorInfo {}

export type LlmErrorOptions = ErrorOptions & { readonly retry?: LlmErrorRetryOptions };

export class LlmError extends Error {
  readonly info: LlmErrorInfo;

  constructor(info: LlmErrorInfo | string, options?: LlmErrorOptions) {
    const resolved =
      typeof info === "string"
        ? UnknownErrorInfo.create({ message: info, retry: options?.retry })
        : info;
    super(resolved.message, options);
    this.name = new.target.name;
    this.info = resolved;
  }
}

export interface LlmResponse {
  readonly message: AssistantMessage;
  readonly error?: LlmErrorInfo;
  readonly usage?: LlmUsage;
}

// Set on a reply that ended early; holds the error that cut it off, such as an abort or max_tokens.
export const IncompleteField = MessageMeta.defineField("core:llm:incomplete", LlmErrorInfo.schema());

export interface LlmStream extends AsyncIterable<LlmChunk> {
  result(): Promise<LlmResponse>;
}

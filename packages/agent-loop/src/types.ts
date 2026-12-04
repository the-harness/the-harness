import type { ContextBatch } from "@harness/context";
import type { HookSlot } from "@harness/hooks";
import {
  MessageMeta,
  type LlmChunk,
  type LlmRequest,
  type LlmResponse,
  type LlmStream,
  type Message,
} from "@harness/llm";
import { z } from "zod";

export const SupplementaryField = MessageMeta.defineField(
  "core:agent-loop:supplementary",
  z.boolean(),
);

export interface LlmInputPayload {
  readonly systemPrompt?: string;
  readonly tools?: LlmRequest["tools"];
  readonly messages: LlmRequest["messages"];
}

export interface ReadBatchInput {
  readonly batch: ContextBatch;
  readonly messages: Message[];
}

export interface HandleOutputInput {
  readonly response: LlmResponse;
  readonly signal: AbortSignal;
}

export interface AgentLoopHooks {
  readonly shouldSend: HookSlot<void, boolean>;
  readonly readBatch: HookSlot<ReadBatchInput, boolean | Promise<boolean>>;
  readonly transformContext: HookSlot<void, Promise<LlmInputPayload>>;
  readonly stream: HookSlot<LlmRequest, LlmStream>;
  readonly streamChunk: HookSlot<LlmChunk, void>;
  readonly handleOutput: HookSlot<HandleOutputInput, Promise<void>>;
  readonly handleError: HookSlot<unknown, Promise<void>>;
}

export type LoopStopReason = "completed" | "aborted" | "max_tokens";

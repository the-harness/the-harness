import type { ContextBatch } from "@harness/context";
import type { HookSlot } from "@harness/hooks";
import {
  LlmErrorInfo,
  Message,
  MessageMeta,
  type LlmChunk,
  type LlmResponse,
} from "@harness/llm";
import { variant } from "@harness/variants";
import { z } from "zod";
import type { ConstructContext } from "./constructContext.ts";

export const SupplementaryField = MessageMeta.defineField(
  "core:agent-loop:supplementary",
  z.boolean(),
);

@variant("core:agent-loop:run-error")
export class RunErrorMessage extends Message {
  declare readonly error: LlmErrorInfo;

  constructor(props?: Record<string, unknown>) {
    super(props);
    this.meta.set(SupplementaryField, true);
  }
}

export type ConstructBatchHandler = (batch: ContextBatch) => void | Promise<void>;

export interface ConstructMessagesInput {
  readonly context: ConstructContext;
  readonly signal: AbortSignal;
}

export interface HandleOutputInput {
  readonly response: LlmResponse;
  readonly signal: AbortSignal;
}

export interface HandleErrorInput {
  readonly error: LlmErrorInfo;
  readonly signal: AbortSignal;
}

export interface AgentLoopHooks {
  readonly constructMessages: HookSlot<ConstructMessagesInput, Promise<ConstructBatchHandler>>;
  readonly batchMessages: HookSlot<readonly Message[], Promise<readonly Message[]>>;
  readonly streamChunk: HookSlot<LlmChunk, Promise<void>>;
  readonly handleOutput: HookSlot<HandleOutputInput, Promise<void>>;
  readonly handleError: HookSlot<HandleErrorInput, Promise<void>>;
}

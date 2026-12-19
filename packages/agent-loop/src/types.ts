import { ContextState, type ContextEntry } from "@harness/context";
import type { HookSlot } from "@harness/hooks";
import {
  LlmErrorInfo,
  type Message,
  type LlmChunk,
  type LlmResponse,
} from "@harness/llm";
import { ModelUsageSource } from "@harness/model";
import { variant } from "@harness/variants";
import { z } from "zod";
import type { ConstructContext } from "./constructContext.ts";

// Why the loop stopped at the committed head; cleared when the user resumes.
export const StopField = ContextState.defineField("core:agent-loop:stop", LlmErrorInfo.schema());

@variant("core:agent-loop:usage-source")
export class AgentLoopUsageSource extends ModelUsageSource {
  override get label(): string {
    return "Agent Loop";
  }
}

export type ConstructEntryHandler = (entry: ContextEntry) => void | Promise<void>;

export interface ConstructMessagesInput {
  readonly context: ConstructContext;
  readonly signal: AbortSignal;
  readonly readOnly?: boolean;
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
  readonly constructMessages: HookSlot<ConstructMessagesInput, Promise<ConstructEntryHandler>>;
  readonly prepareMessages: HookSlot<readonly Message[], Promise<readonly Message[]>>;
  readonly streamChunk: HookSlot<LlmChunk, Promise<void>>;
  readonly handleOutput: HookSlot<HandleOutputInput, Promise<void>>;
  readonly handleError: HookSlot<HandleErrorInput, Promise<void>>;
}

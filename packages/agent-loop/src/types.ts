import { ContextState } from "@harness/context";
import type { HookSlot } from "@harness/hooks";
import {
  LlmErrorInfo,
  type LlmChunk,
  type LlmResponse,
} from "@harness/llm";
import { ModelUsageSource } from "@harness/model";
import { variant } from "@harness/variants";

// Why the loop stopped at the committed head; cleared when the user resumes.
export const StopField = ContextState.defineField("core:agent-loop:stop", LlmErrorInfo.schema());

@variant("core:agent-loop:usage-source")
export class AgentLoopUsageSource extends ModelUsageSource {
  override get label(): string {
    return "Agent Loop";
  }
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
  readonly streamChunk: HookSlot<LlmChunk, Promise<void>>;
  readonly handleOutput: HookSlot<HandleOutputInput, Promise<void>>;
  readonly handleError: HookSlot<HandleErrorInput, Promise<void>>;
}

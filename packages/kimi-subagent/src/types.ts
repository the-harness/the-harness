import type { Branded } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import type { KimiTaskKind, KimiTaskStatus } from "@harness/kimi-tools";
import type { ToolCallId } from "@harness/llm";
import type { LlmModelCapability } from "@harness/model";
import { SessionDigest } from "@harness/session-digest";
import type { SessionId } from "@harness/session-manager/types";
import { z } from "zod";

export type KimiSubagentId = Branded<"KimiSubagentId">;

export type KimiSubagentPhase =
  | "queued"
  | "spawning"
  | "running"
  | "completed"
  | "failed"
  | "backgrounded"
  | "cancelled";

export type KimiSubagentStopReason =
  | "completed"
  | "max_tokens"
  | "filtered"
  | "provider_error"
  | "cancelled"
  | "stopped"
  | "timed_out"
  | "error";

export interface KimiSubagentUsage {
  readonly input: number;
  readonly output: number;
  readonly cache_read?: number;
  readonly cache_write?: number;
}

export interface KimiSubagentToolCallSummary {
  readonly id: ToolCallId;
  readonly name: string;
  readonly target?: string;
  readonly status: "running" | "ok" | "error";
  readonly outputTail?: string;
  readonly startedAt: number;
  readonly endedAt?: number;
}

export interface KimiSubagentSnapshot {
  readonly agentId: KimiSubagentId;
  readonly parentAgentId: SessionId;
  readonly contextId: SessionId;
  readonly profileName: string;
  readonly description: string;
  readonly prompt: string;
  readonly parentToolCallId?: ToolCallId;
  readonly swarmIndex?: number;
  readonly swarmItem?: string;
  readonly taskId?: string;
  readonly detached: boolean;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly phase: KimiSubagentPhase;
  readonly toolCount: number;
  readonly ongoingToolCalls: readonly KimiSubagentToolCallSummary[];
  readonly finishedToolCalls: readonly KimiSubagentToolCallSummary[];
  readonly latestThinkingTail?: string;
  readonly latestTextTail?: string;
  readonly latestToolOutputTail?: string;
  readonly resultText?: string;
  readonly error?: string;
  readonly stopReason?: KimiSubagentStopReason;
  readonly usage?: KimiSubagentUsage;
  readonly startedAt: number;
  readonly endedAt?: number;
}

export interface KimiTaskSummary {
  readonly taskId: string;
  readonly kind: KimiTaskKind;
  readonly description: string;
  readonly status: KimiTaskStatus;
  readonly detached: boolean;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly stopReason?: string;
  readonly parentToolCallId?: ToolCallId;
  readonly agentId?: KimiSubagentId;
  readonly profileName?: string;
  readonly model?: string;
  readonly command?: string;
  readonly pid?: number;
  readonly exitCode?: number | null;
  readonly outputPreview?: string;
}

// Extensible: callers can register additional subagent profiles via KimiAgentProfileRegistry.
export interface KimiAgentProfile {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
  readonly subagents?: readonly string[];
  readonly readOnly?: boolean;
  readonly roleInstructions?: string;
  readonly promptPrefix?: (cwd: string) => Promise<string>;
}

export interface KimiSecondaryModelConfig {
  readonly alias: string;
  readonly provider: string;
  readonly model: string;
  readonly description?: string;
  readonly reasoning?: boolean | string;
  readonly capabilities?: readonly LlmModelCapability[];
}

export interface KimiSubagentServiceOptions {
  readonly secondaryModels?: readonly KimiSecondaryModelConfig[];
  readonly defaultSecondaryModel?: string;
}

export interface KimiSubagentRunOptions {
  readonly agentId?: KimiSubagentId;
  readonly prompt: string;
  readonly description: string;
  readonly profileName?: string;
  readonly resumeAgentId?: KimiSubagentId;
  readonly runInBackground?: boolean;
  readonly model?: string;
  readonly parentToolCallId?: ToolCallId;
  readonly swarmIndex?: number;
  readonly swarmItem?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly cwdOverride?: string;
  readonly taskId?: string;
  readonly onReady?: () => void;
}

export interface KimiSubagentRunHandle {
  readonly agentId: KimiSubagentId;
  readonly profileName: string;
  readonly taskId?: string;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly partialOutput: () => string;
  readonly detach: () => void;
  readonly onDetach: (callback: () => void) => void;
  readonly completion: Promise<KimiSubagentRunOutcome>;
}

export interface KimiSubagentRunOutcome {
  readonly agentId: KimiSubagentId;
  readonly profileName: string;
  readonly status: "completed" | "failed" | "aborted" | "backgrounded";
  readonly stopReason: KimiSubagentStopReason;
  readonly result: string;
  readonly error?: string;
  readonly usage?: KimiSubagentUsage;
  readonly taskId?: string;
  readonly detachedByUser?: boolean;
}

export const KimiSubagentMetaField = SessionDigest.defineField(
  "core:kimi-subagent:meta",
  z.object({
    profileName: z.string(),
    parentToolCallId: brandedSchema<ToolCallId>(z.string()).optional(),
    swarmIndex: z.number().optional(),
    swarmItem: z.string().optional(),
    cwdOverride: z.string().optional(),
    thinkingEffort: z.string().optional(),
  }),
);

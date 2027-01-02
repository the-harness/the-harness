import type { KimiSubagentId } from "@harness/kimi-subagent";
import type { ToolCallId } from "@harness/llm";
import { BuiltinSlashCommand } from "@harness/slash-commands";
import { z } from "zod";

export class SwarmSlashCommand extends BuiltinSlashCommand.withFields({
  name: z.string().default("swarm"),
  description: z.string().default("Toggle agent swarm mode or run a task in swarm mode"),
  argumentHint: z.string().default("[on|off|<task>]"),
}) {}

export type SwarmModeTrigger = "command" | "task" | "tool";

export interface SwarmModeState {
  readonly active: boolean;
  readonly trigger: SwarmModeTrigger | null;
  readonly reminderDelivered: boolean;
}

export type SwarmMemberPhase =
  | "pending"
  | "queued"
  | "suspended"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface SwarmMemberSnapshot {
  readonly index: number;
  readonly key: string;
  readonly kind: "spawn" | "resume";
  readonly agentId?: KimiSubagentId;
  readonly profileName: string;
  readonly item?: string;
  readonly prompt: string;
  readonly phase: SwarmMemberPhase;
  readonly ticks: number;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly latestText?: string;
  readonly completedText?: string;
  readonly failureText?: string;
  readonly suspendedReason?: string;
  readonly startedAt?: number;
  readonly endedAt?: number;
}

export interface SwarmRunSnapshot {
  readonly toolCallId: ToolCallId;
  readonly description: string;
  readonly subagentType: string;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly inputComplete: boolean;
  readonly members: readonly SwarmMemberSnapshot[];
  readonly failed: boolean;
  readonly aborted: boolean;
  readonly startedAt: number;
  readonly endedAt?: number;
}

export type SwarmTimelineMarkerKind = "activated" | "deactivated" | "ended";

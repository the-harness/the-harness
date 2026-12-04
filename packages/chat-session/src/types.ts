import type { AgentPresetIcon } from "@harness/agent-preset";
import type { LlmModelCapability } from "@harness/llm";
import { z } from "zod";
import { MessageMeta, type LlmChunk } from "@harness/llm";
import { SessionMeta } from "@harness/session-catalog/types";
import type { FieldKey, SerializedVariant } from "@harness/variants";

export {
  BuiltinSlashCommand,
  ChatSlashCommand,
  CommandMessage,
  SkillSlashCommand,
  type SlashCommandContext,
} from "@harness/slash-commands";

// Field names predate the split from ui-chat and are already stored with messages.
export const ChatDurationField = MessageMeta.defineField("core:ui-chat:duration-ms", z.number());
export const ChatTimestampField = MessageMeta.defineField("core:ui-chat:timestamp", z.number());
export const TurnGroupField = MessageMeta.defineField("core:ui-chat:turn-group", z.string());

export type ChatReasoning = boolean | string;
const chatReasoningSchema: z.ZodType<ChatReasoning> = z.union([z.boolean(), z.string()]);

export const ChatReasoningField = SessionMeta.defineField(
  "core:ui-chat:reasoning",
  z.record(z.string(), chatReasoningSchema),
);
export const AcpModeField = SessionMeta.defineField("core:acp-coding-agent:mode", z.string());

export interface ChatRunOptions {
  readonly modelId?: string;
  readonly presetId?: string;
  readonly reasoning?: ChatReasoning | null;
}

// A run is replayed from core types: committed messages (consumed input, each step's final assistant message, tool results) and the chunks of the step in progress.
export type ChatStreamEvent =
  | { readonly type: "message"; readonly message: SerializedVariant }
  | { readonly type: "chunk"; readonly chunk: Exclude<LlmChunk, { readonly type: "finish" }> }
  | { readonly type: "tool_output"; readonly id: string; readonly delta: string }
  | { readonly type: "error"; readonly message: string };

export interface ChatRunEnd {
  readonly stopReason: "completed" | "aborted" | "error";
  readonly reply?: string;
  readonly error?: string;
}

export interface ChatRunState {
  readonly runId: string | null;
  readonly before: number;
  readonly notice: string;
}

export interface ChatMessagesPage {
  readonly messages: readonly SerializedVariant[];
  readonly nextBefore: number | null;
  readonly hasMore: boolean;
}

export interface ChatPresetMode {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

export interface ChatPreset {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly icon?: AgentPresetIcon;
  readonly modelManaged?: boolean;
  readonly defaultModelId?: string;
  readonly modes?: readonly ChatPresetMode[];
  readonly defaultModeId?: string;
}

export type ChatModelCapability = LlmModelCapability;

export interface ChatModel {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly reasoning?: boolean | readonly string[];
  readonly defaultReasoning?: ChatReasoning;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly capabilities?: readonly ChatModelCapability[];
}

export const ChatRunStateSchema: z.ZodType<ChatRunState> = z.object({
  runId: z.string().nullable(),
  before: z.number().int().nonnegative(),
  notice: z.string(),
});

export const ChatRunOptionsSchema: z.ZodType<ChatRunOptions> = z.object({
  modelId: z.string().optional(),
  presetId: z.string().optional(),
  reasoning: z.union([z.boolean(), z.string()]).nullable().optional(),
});

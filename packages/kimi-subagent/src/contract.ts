import { brandedSchema } from "@harness/brand/zod";
import type { ChatMessagesPage } from "@harness/chat-transcript/types";
import type { ToolCallId } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import type { KimiSubagentId, KimiSubagentSnapshot, KimiTaskSummary } from "./types.ts";

export const KimiSubagentStateSyncContract = defineStateSyncContract("kimi-subagent", {
  agents: stateSync.value(z.record(z.string(), z.custom<KimiSubagentSnapshot>())),
  tasks: stateSync.value(z.array(z.custom<KimiTaskSummary>())),
});

export const KimiSubagentRpcContract = defineRpcContract("kimi-subagent", {
  loadMessages: rpc.call(
    z.object({
      agentId: brandedSchema<KimiSubagentId>(z.string()),
      before: z.number().optional(),
      limit: z.number().optional(),
    }),
    z.custom<ChatMessagesPage>(),
  ),
  stop: rpc.call(
    z.object({
      agentId: brandedSchema<KimiSubagentId>(z.string()),
      reason: z.string().optional(),
    }),
    z.boolean(),
  ),
  detach: rpc.call(
    z.object({
      toolCallId: brandedSchema<ToolCallId>(z.string()).optional(),
      agentId: brandedSchema<KimiSubagentId>(z.string()).optional(),
    }),
    z.number(),
  ),
  stopTask: rpc.call(
    z.object({
      taskId: z.string(),
      reason: z.string().optional(),
    }),
    z.boolean(),
  ),
  sendMessage: rpc.call(
    z.object({
      agentId: brandedSchema<KimiSubagentId>(z.string()),
      text: z.string().min(1),
    }),
    z.boolean(),
  ),
});

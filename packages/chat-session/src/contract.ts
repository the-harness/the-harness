import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { UserMessage } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStreamContract, stream } from "@harness/stream";
import { InteractionResultSchema } from "@harness/user-interaction/types";
import { z } from "zod";
import {
  ChatRunOptionsSchema,
  ChatRunStateSchema,
  type ChatMessagesPage,
  type ChatModel,
  type ChatPresetMode,
  type ChatStreamEvent,
} from "./types.ts";

export const ChatRpcContract = defineRpcContract("chat", {
  listModels: rpc.call(z.void(), z.custom<readonly ChatModel[]>()),
  listPresets: rpc.call(
    z.void(),
    z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().optional(),
        icon: z.object({ src: z.string(), monochrome: z.boolean().optional() }).optional(),
        modelManaged: z.boolean().optional(),
        defaultModelId: z.string().optional(),
        modes: z.custom<readonly ChatPresetMode[]>().optional(),
        defaultModeId: z.string().optional(),
      }),
    ),
  ),
  loadMessages: rpc.call(
    z.object({ before: z.number().optional(), limit: z.number().optional() }).optional(),
    z.custom<ChatMessagesPage>(),
  ),
  configure: rpc.call(ChatRunOptionsSchema, z.void()),
  start: rpc.call(
    z.object({
      modelId: z.string().optional(),
      presetId: z.string().optional(),
      reasoning: z.union([z.boolean(), z.string()]).nullable().optional(),
    }).optional(),
    z.void(),
  ),
  abortRun: rpc.call(z.void(), z.void()),
  releaseTool: rpc.call(z.object({ callId: z.string() }), z.boolean()),
  acknowledgeStatus: rpc.call(z.void(), z.void()),
  resolveInteraction: rpc.call(
    z.object({ id: z.string(), result: InteractionResultSchema }),
    z.boolean(),
  ),
});

export const ChatStreamContract = defineStreamContract("chat", {
  attachStream: stream.channel(z.void(), z.custom<ChatStreamEvent>()),
});

export const ChatModelsStateSyncContract = defineStateSyncContract("chatModels", {
  revision: stateSync.value(z.string()),
});

export const ChatPresetsStateSyncContract = defineStateSyncContract("chatPresets", {
  revision: stateSync.value(z.string()),
});

export const ChatStateSyncContract = defineStateSyncContract("chat", {
  pending: stateSync.array(UserMessage.schema(), { writable: true }),
  queue: stateSync.array(UserMessage.schema(), { writable: true }),
  status: stateSync.value(ChatRunStateSchema),
  releasableCallIds: stateSync.value(z.array(z.string())),
});

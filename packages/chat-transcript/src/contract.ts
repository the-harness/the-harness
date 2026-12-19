import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStreamContract, stream } from "@harness/stream";
import type { SerializedVariant } from "@harness/variants";
import { z } from "zod";
import type { ChatMessagesPage, ChatTurnOutlineEntry } from "./types.ts";

export const ChatTranscriptRpcContract = defineRpcContract("chatTranscript", {
  loadTurnOutline: rpc.call(z.void(), z.custom<readonly ChatTurnOutlineEntry[]>()),
  loadMessages: rpc.call(
    z.object({ before: z.number().optional(), limit: z.number().optional() }).optional(),
    z.custom<ChatMessagesPage>(),
  ),
});

export const ChatTranscriptStreamContract = defineStreamContract("chatTranscript", {
  subscribe: stream.channel(z.void(), z.custom<SerializedVariant>()),
});

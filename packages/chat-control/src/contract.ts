import { brandedSchema } from "@harness/brand/zod";
import { UserMessage } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import type { ChatRunId } from "./types.ts";

export const ChatControlRpcContract = defineRpcContract("chatControl", {
  start: rpc.call(UserMessage.schema(), z.void()),
  abortRun: rpc.call(z.void(), z.void()),
  steer: rpc.call(z.void(), z.void()),
});

export const ChatControlStateSyncContract = defineStateSyncContract("chatControl", {
  runId: stateSync.value(brandedSchema<ChatRunId>(z.string()).nullable()),
  notice: stateSync.value(z.string()),
});

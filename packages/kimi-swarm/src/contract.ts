import { brandedSchema } from "@harness/brand/zod";
import type { ToolCallId } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import type { SwarmModeState, SwarmRunSnapshot } from "./types.ts";

export const KimiSwarmStateSyncContract = defineStateSyncContract("kimi-swarm", {
  mode: stateSync.value(z.custom<SwarmModeState>()),
  runs: stateSync.value(z.record(z.string(), z.custom<SwarmRunSnapshot>())),
});

export const KimiSwarmRpcContract = defineRpcContract("kimi-swarm", {
  setMode: rpc.call(
    z.object({
      active: z.boolean(),
      trigger: z.enum(["command", "task"]).optional(),
    }),
    z.custom<SwarmModeState>(),
  ),
  abortSwarm: rpc.call(
    z.object({
      toolCallId: brandedSchema<ToolCallId>(z.string()),
    }),
    z.boolean(),
  ),
});

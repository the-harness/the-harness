import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import type { ChatPreset } from "./types.ts";

export const AgentPresetRpcContract = defineRpcContract("agentPreset", {
  select: rpc.call(z.object({ presetId: z.string() }), z.void()),
});

export const AgentPresetStateSyncContract = defineStateSyncContract("agentPreset", {
  presets: stateSync.value(z.custom<readonly ChatPreset[]>()),
});

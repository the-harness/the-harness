import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import type { AgentPresetId, ChatPreset } from "./types.ts";

export const AgentPresetRpcContract = defineRpcContract("agentPreset", {
  select: rpc.call(z.object({ presetId: brandedSchema<AgentPresetId>(z.string()) }), z.void()),
});

export const AgentPresetStateSyncContract = defineStateSyncContract("agentPreset", {
  presets: stateSync.value(z.custom<readonly ChatPreset[]>()),
});

export const AgentPresetSessionStateSyncContract = defineStateSyncContract("agentPreset:session", {
  selectedPreset: stateSync.value(z.custom<ChatPreset | null>()),
});

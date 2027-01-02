import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const AcpModeSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
});

export type AcpMode = z.infer<typeof AcpModeSchema>;

export const AcpPresetModesSchema = z.object({
  modes: z.array(AcpModeSchema).readonly(),
  defaultModeId: z.string().optional(),
});

export type AcpPresetModes = z.infer<typeof AcpPresetModesSchema>;

export const AcpModeRpcContract = defineRpcContract("acpMode", {
  setMode: rpc.call(
    z.object({ sessionId: brandedSchema<SessionId>(z.string()), mode: z.string() }),
    z.void(),
  ),
});

export const AcpModeStateSyncContract = defineStateSyncContract("acpMode", {
  modes: stateSync.value(z.record(z.string(), AcpPresetModesSchema).readonly()),
});

import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import type { TowerModeState } from "./types.ts";

export const KimiTowerStateSyncContract = defineStateSyncContract("kimi-tower", {
  mode: stateSync.value(z.custom<TowerModeState>()),
});

export const KimiTowerRpcContract = defineRpcContract("kimi-tower", {
  setMode: rpc.call(
    z.object({
      active: z.boolean(),
      base: z.string().optional(),
    }),
    z.custom<TowerModeState>(),
  ),
  status: rpc.call(z.void(), z.string()),
  teardown: rpc.call(
    z.object({
      force: z.boolean().optional(),
      dryRun: z.boolean().optional(),
    }),
    z.string(),
  ),
});

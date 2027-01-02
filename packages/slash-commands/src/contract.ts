import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const SlashCommandSummarySchema = z.object({
  name: z.string(),
  description: z.string(),
  argumentHint: z.string().optional(),
  requiresArgs: z.boolean().optional(),
});

export type SlashCommandSummary = z.infer<typeof SlashCommandSummarySchema>;

export const SlashCommandsStateSyncContract = defineStateSyncContract("slash-commands", {
  commands: stateSync.value(z.array(SlashCommandSummarySchema)),
});

export const SlashCommandsRpcContract = defineRpcContract("slash-commands", {
  execute: rpc.call(
    z.object({
      name: z.string(),
      args: z.string().optional(),
    }),
    z.boolean(),
  ),
});

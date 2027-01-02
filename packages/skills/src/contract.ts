import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import { SkillMessage } from "./message.ts";

export const SkillSummarySchema = z.object({
  name: z.string(),
  description: z.string(),
});

export type SkillSummary = z.infer<typeof SkillSummarySchema>;

export const SkillsStateSyncContract = defineStateSyncContract("skills", {
  skills: stateSync.value(z.array(SkillSummarySchema)),
});

export const SkillsRpcContract = defineRpcContract("skills", {
  expand: rpc.call(
    z.object({ name: z.string(), args: z.string().optional() }),
    z.string().nullable(),
  ),
  createMessage: rpc.call(
    z.object({ name: z.string(), args: z.string().optional() }),
    SkillMessage.schema().nullable(),
  ),
});

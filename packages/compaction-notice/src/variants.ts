import { Message } from "@harness/llm";
import { variant } from "@harness/variants";
import { z } from "zod";

export const CompactionReasonSchema = z.enum(["manual", "threshold", "overflow"]);
export type CompactionReason = z.infer<typeof CompactionReasonSchema>;

@variant("core:compaction:notice")
export class CompactionNoticeMessage extends Message {
  override readonly triggersStep: boolean = true;
  declare readonly reason: CompactionReason;
  declare readonly summary?: string;
  declare readonly tokensBefore?: number;
  declare readonly tokensAfter?: number;
  declare readonly durationMs?: number;
}

export const CompactionLiveStatusSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("running"),
    reason: CompactionReasonSchema,
    startedAt: z.number(),
  }),
  z.object({
    state: z.literal("failed"),
    reason: CompactionReasonSchema,
    message: z.string(),
  }),
]);

export type CompactionLiveStatus = z.infer<typeof CompactionLiveStatusSchema>;

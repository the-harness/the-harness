import { ModelUsageSource } from "@harness/model";
import { SessionDigest } from "@harness/session-digest/types";
import { variant } from "@harness/variants";
import { z } from "zod";

const sessionTitleSourceSchema = z.enum(["fallback", "generated", "custom"]);
export type SessionTitleSource = z.infer<typeof sessionTitleSourceSchema>;

export const sessionTitleField = SessionDigest.defineField(
  "core:session-title:title",
  z.string(),
);
export const sessionTitleSourceField = SessionDigest.defineField(
  "core:session-title:source",
  sessionTitleSourceSchema,
);

@variant("core:session-title:usage-source")
export class SessionTitleUsageSource extends ModelUsageSource {
  override get label(): string {
    return "Session Title";
  }
}

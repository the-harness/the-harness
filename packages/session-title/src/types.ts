import { SessionDigest } from "@harness/session-digest/types";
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

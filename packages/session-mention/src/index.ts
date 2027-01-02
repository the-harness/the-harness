import { MentionBlock } from "@harness/mentions";
import type { SessionId } from "@harness/session-manager/types";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("core:mention:session")
export class SessionMentionBlock extends MentionBlock.withFields({
  sessionId: z.custom<SessionId>((v) => typeof v === "string"),
  label: z.string(),
}) {}

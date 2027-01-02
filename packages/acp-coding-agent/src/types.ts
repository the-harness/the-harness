import { SessionDigest } from "@harness/session-digest/types";
import { z } from "zod";

export const AcpModeField = SessionDigest.defineField("core:acp-coding-agent:mode", z.string());

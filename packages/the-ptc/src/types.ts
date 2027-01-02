import { ToolResultMessage } from "@harness/llm";
import { variant } from "@harness/variants";
import { z } from "zod";

export type {
  PtcEvaluateModuleOptions,
  PtcExecutionContext,
  PtcLogEntry,
  PtcLogType,
  PtcNamespace,
} from "@harness/ptc-namespaces";

export const PTC_RUN_CODE_TOOL_NAME = "run_code";
export const PTC_DEFAULT_TIMEOUT_MS = 30_000;
export const PTC_MAX_TIMEOUT_MS = 600_000;

@variant("core:the-ptc:tool-result")
export class PtcToolResultMessage extends ToolResultMessage.withFields({
  wallTimeMs: z.number(),
  ptcStatus: z.enum(["ok", "error", "timeout", "aborted"]),
  ptcError: z.string().optional(),
}) {}

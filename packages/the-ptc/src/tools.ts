import { FreeformToolDeclaration, type ToolDeclaration } from "@harness/llm";
import { type ToolDefinition } from "@harness/tool-call";
import { z } from "zod";
import { parseRunCodeSource, RUN_CODE_GRAMMAR } from "./pragma.ts";
import type { ThePtcService } from "./service.ts";
import { PTC_MAX_TIMEOUT_MS, PTC_RUN_CODE_TOOL_NAME } from "./types.ts";

const runCodeFallbackParameters = z.toJSONSchema(
  z.object({
    code: z.string(),
    description: z.string(),
    timeout: z.number().int().min(1).max(PTC_MAX_TIMEOUT_MS).optional(),
  }),
) as Record<string, unknown>;

export function createRunCodeTool(service: ThePtcService): ToolDefinition {
  return {
    name: PTC_RUN_CODE_TOOL_NAME,
    declaration(): ToolDeclaration {
      const description = service.renderDescription();
      return FreeformToolDeclaration.create({
        name: PTC_RUN_CODE_TOOL_NAME,
        description,
        freeformDescription: description,
        parameters: runCodeFallbackParameters,
        grammar: RUN_CODE_GRAMMAR,
      });
    },
    invoke(call, ctx) {
      return service.runCode(parseRunCodeSource(call.arguments), ctx);
    },
  } as ToolDefinition;
}

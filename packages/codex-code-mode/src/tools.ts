import { FreeformToolDeclaration, type ToolDeclaration } from "@harness/llm";
import { ZodToolDefinition, type ToolDefinition } from "@harness/tool-call";
import { z } from "zod";
import {
  CODE_MODE_EXEC_GRAMMAR,
  CODE_MODE_EXEC_TOOL_NAME,
  CODE_MODE_WAIT_TOOL_NAME,
} from "./pragma.ts";
import { TOOL_SEARCH_DEFAULT_LIMIT, TOOL_SEARCH_TOOL_NAME } from "./search.ts";
import type { CodexCodeModeService } from "./service.ts";

const EXEC_FALLBACK_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: { input: { type: "string" } },
  required: ["input"],
  additionalProperties: false,
};

export function createCodexExecTool(service: CodexCodeModeService): ToolDefinition {
  return {
    name: CODE_MODE_EXEC_TOOL_NAME,
    declaration(): ToolDeclaration {
      return FreeformToolDeclaration.create({
        name: CODE_MODE_EXEC_TOOL_NAME,
        description: service.renderExecDescription(),
        parameters: EXEC_FALLBACK_PARAMETERS,
        grammar: CODE_MODE_EXEC_GRAMMAR,
      });
    },
    invoke(call, ctx) {
      return service.exec(call.arguments, ctx);
    },
  } as ToolDefinition;
}

export function createCodexWaitTool(service: CodexCodeModeService): ToolDefinition {
  return ZodToolDefinition.create({
    name: CODE_MODE_WAIT_TOOL_NAME,
    description: [
      "- Use `wait` only after `exec` returns `Script running with cell ID ...`.",
      "- `cell_id` identifies the running `exec` cell to resume.",
      "- `yield_time_ms` controls how long to wait for more output before yielding again. Defaults to 10000 ms.",
      "- `max_tokens` limits how much new output this wait call returns. Defaults to 10000 tokens.",
      "- `terminate: true` stops the running cell; false or omitted waits for output.",
      "- `wait` returns only the new output since the last yield, or the final completion or termination result for that cell.",
      "- If the cell is still running, `wait` may yield again with the same `cell_id`.",
      "- If the cell has already finished, `wait` returns the completed result and closes the cell.",
    ].join("\n"),
    parameters: z.object({
      cell_id: z.string().describe("Running exec cell ID"),
      yield_time_ms: z.number().int().nonnegative().optional().describe("Wait duration before yielding again"),
      max_tokens: z.number().int().positive().optional().describe("Max output tokens to return"),
      terminate: z.boolean().optional().describe("Set true to terminate the running cell"),
    }),
    execute: (input, ctx) => service.wait(input, ctx),
  });
}

export function createCodexToolSearchTool(service: CodexCodeModeService): ToolDefinition {
  return ZodToolDefinition.create({
    name: TOOL_SEARCH_TOOL_NAME,
    description: [
      "# Tool discovery",
      "",
      "Searches over deferred tool metadata with BM25 and exposes matching tools for the next model call.",
      "Some tools may not have been provided upfront; use `tool_search` to discover required tools and inspect their parameters.",
    ].join("\n"),
    parameters: z.object({
      query: z.string().describe("Search query for deferred tools."),
      limit: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(`Maximum number of tools to return. Defaults to ${TOOL_SEARCH_DEFAULT_LIMIT}.`),
    }),
    execute: (input, ctx) => service.toolSearch(input, ctx),
  });
}

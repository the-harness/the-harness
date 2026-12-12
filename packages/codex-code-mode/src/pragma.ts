import type { ToolGrammar } from "@harness/llm";

export const CODE_MODE_EXEC_TOOL_NAME = "exec";
export const CODE_MODE_WAIT_TOOL_NAME = "wait";
export const DEFAULT_EXEC_YIELD_TIME_MS = 10_000;
export const DEFAULT_WAIT_YIELD_TIME_MS = 10_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 10_000;

export const CODE_MODE_EXEC_GRAMMAR: ToolGrammar = {
  syntax: "lark",
  definition: `
start: pragma_source | plain_source
pragma_source: PRAGMA_LINE NEWLINE SOURCE
plain_source: SOURCE

PRAGMA_LINE: /[ \\t]*\\/\\/ @exec:[^\\r\\n]*/
NEWLINE: /\\r?\\n/
SOURCE: /[\\s\\S]+/
`,
};

export interface ParsedExecSource {
  readonly code: string;
  readonly yieldTimeMs?: number;
  readonly maxOutputTokens?: number;
}

export function parseExecSource(raw: string): ParsedExecSource {
  const newlineIdx = raw.indexOf("\n");
  const firstLine = (newlineIdx === -1 ? raw : raw.slice(0, newlineIdx)).trim();
  if (!firstLine.startsWith("// @exec:")) {
    return { code: raw };
  }
  const rest = newlineIdx === -1 ? "" : raw.slice(newlineIdx + 1);
  if (newlineIdx === -1 || rest.trim().length === 0) {
    throw new Error("Invalid // @exec: pragma: script source must follow pragma line");
  }
  const pragmaBody = firstLine.slice("// @exec:".length).trim();
  if (pragmaBody.length === 0) {
    return { code: rest };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(pragmaBody);
  } catch (error) {
    throw new Error(
      `Invalid // @exec: pragma JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid // @exec: pragma: expected a JSON object");
  }
  const record = parsed as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "yield_time_ms" && key !== "max_output_tokens") {
      throw new Error(`Invalid // @exec: pragma: unknown field '${key}'`);
    }
  }
  const yieldTimeMs = record["yield_time_ms"];
  const maxOutputTokens = record["max_output_tokens"];
  if (
    yieldTimeMs !== undefined &&
    (typeof yieldTimeMs !== "number" || !Number.isSafeInteger(yieldTimeMs) || yieldTimeMs < 0)
  ) {
    throw new Error("Invalid // @exec: pragma: yield_time_ms must be a non-negative safe integer");
  }
  if (
    maxOutputTokens !== undefined &&
    (typeof maxOutputTokens !== "number" ||
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens <= 0)
  ) {
    throw new Error("Invalid // @exec: pragma: max_output_tokens must be a positive safe integer");
  }
  return {
    code: rest,
    ...(yieldTimeMs !== undefined ? { yieldTimeMs } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
  };
}

import type { ToolGrammar } from "@harness/llm";
import { PTC_MAX_TIMEOUT_MS } from "./types.ts";

export const RUN_CODE_GRAMMAR: ToolGrammar = {
  syntax: "lark",
  definition: `
start: PRAGMA_LINE NEWLINE SOURCE

PRAGMA_LINE: /[ \\t]*\\/\\/ @run_code:[^\\r\\n]*/
NEWLINE: /\\r?\\n/
SOURCE: /[\\s\\S]+/
`,
};

export interface ParsedRunCodeSource {
  readonly code: string;
  readonly description: string;
  readonly timeout?: number;
}

export interface PartialParsedRunCodeSource {
  readonly code?: string;
  readonly description?: string;
  readonly timeout?: number;
}

const PRAGMA_PREFIX = "// @run_code:";

function unescapePartialJsonString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"') break;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    switch (next) {
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case '"':
      case "\\":
      case "/":
        out += next;
        break;
      case "u": {
        const hex = raw.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        }
        break;
      }
      default:
        out += next;
    }
  }
  return out;
}

function unwrapStreamingInput(raw: string): string {
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith("{")) return raw;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.input === "string") {
      return parsed.input;
    }
  } catch {
    const match = trimmed.match(/^\{\s*"input"\s*:\s*"([\s\S]*)$/);
    if (match) return unescapePartialJsonString(match[1]!);
  }
  return raw;
}

/** Best-effort parser for streaming/incomplete run_code arguments (for UI display). */
export function parseRunCodeSourcePartial(raw: string | undefined): PartialParsedRunCodeSource | undefined {
  if (!raw) return undefined;
  try {
    return parseRunCodeSource(raw);
  } catch {
    // Fall back to partial/streaming parsing below.
  }

  const source = unwrapStreamingInput(raw);
  const newlineIdx = source.indexOf("\n");
  const firstLine = (newlineIdx === -1 ? source : source.slice(0, newlineIdx)).trim();

  if (firstLine.startsWith(PRAGMA_PREFIX)) {
    const body = firstLine.slice(PRAGMA_PREFIX.length).trim();
    let description: string | undefined;
    let timeout: number | undefined;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (typeof parsed.description === "string" && parsed.description.trim()) {
          description = parsed.description.trim();
        }
        if (typeof parsed.timeout === "number") {
          timeout = parsed.timeout;
        }
      }
    } catch {
      const descMatch = body.match(/"description"\s*:\s*"((?:[^"\\]|\\.)*)/);
      if (descMatch?.[1]) {
        const partial = unescapePartialJsonString(descMatch[1]).trim();
        if (partial) description = partial;
      }
    }
    const code = newlineIdx === -1 ? undefined : source.slice(newlineIdx + 1);
    return {
      ...(code && code.length > 0 ? { code } : {}),
      ...(description ? { description } : {}),
      ...(timeout !== undefined ? { timeout } : {}),
    };
  }

  if (source.trimStart().startsWith("{")) {
    try {
      const record = JSON.parse(source) as Record<string, unknown>;
      if (record && typeof record === "object" && !Array.isArray(record) && typeof record.code === "string") {
        return {
          code: record.code,
          description: typeof record.description === "string" ? record.description.trim() : undefined,
          timeout: typeof record.timeout === "number" ? record.timeout : undefined,
        };
      }
    } catch {
      return undefined;
    }
  }

  return source.length > 0 ? { code: source } : undefined;
}

function validateRunCodeObject(record: Record<string, unknown>, code: string, label: string): ParsedRunCodeSource {
  const description = record.description;
  if (typeof description !== "string" || description.trim().length === 0) {
    throw new Error(`Invalid ${label}: 'description' must be a non-empty string`);
  }

  const timeout = record.timeout;
  if (
    timeout !== undefined &&
    (typeof timeout !== "number" ||
      !Number.isSafeInteger(timeout) ||
      timeout <= 0 ||
      timeout > PTC_MAX_TIMEOUT_MS)
  ) {
    throw new Error(
      `Invalid ${label}: 'timeout' must be an integer between 1 and ${PTC_MAX_TIMEOUT_MS}`,
    );
  }

  return {
    code,
    description: description.trim(),
    ...(timeout !== undefined ? { timeout } : {}),
  };
}

export function parseRunCodeSource(raw: unknown): ParsedRunCodeSource {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (typeof record.code === "string") {
      if (record.code.trim().length === 0) {
        throw new Error("Invalid run_code input: 'code' must be a non-empty string");
      }
      return validateRunCodeObject(record, record.code, "run_code input");
    }
    if (typeof record.input === "string") {
      return parseRunCodeSource(record.input);
    }
    throw new Error(
      "Invalid run_code input: expected pragma source string, { code, description, timeout? }, or { input: string }",
    );
  }
  if (typeof raw !== "string") {
    throw new Error("Invalid run_code input: expected string");
  }

  const trimmedStart = raw.trimStart();
  if (trimmedStart.startsWith("{")) {
    let parsedWrapper: unknown;
    try {
      parsedWrapper = JSON.parse(raw);
    } catch {
      parsedWrapper = undefined;
    }
    if (parsedWrapper && typeof parsedWrapper === "object" && !Array.isArray(parsedWrapper)) {
      const obj = parsedWrapper as Record<string, unknown>;
      if (typeof obj.code === "string") {
        if (obj.code.trim().length === 0) {
          throw new Error("Invalid run_code input: 'code' must be a non-empty string");
        }
        return validateRunCodeObject(obj, obj.code, "run_code input");
      }
      if (typeof obj.input === "string") {
        return parseRunCodeSource(obj.input);
      }
    }
  }

  const newlineIdx = raw.indexOf("\n");
  const firstLine = (newlineIdx === -1 ? raw : raw.slice(0, newlineIdx)).trim();
  if (!firstLine.startsWith(PRAGMA_PREFIX)) {
    throw new Error(
      `Invalid run_code input: first line must be a '${PRAGMA_PREFIX} {"description": "..."}' pragma`,
    );
  }
  const rest = newlineIdx === -1 ? "" : raw.slice(newlineIdx + 1);
  if (newlineIdx === -1 || rest.trim().length === 0) {
    throw new Error("Invalid // @run_code: pragma: JavaScript source must follow pragma line");
  }

  const pragmaBody = firstLine.slice(PRAGMA_PREFIX.length).trim();
  if (pragmaBody.length === 0) {
    throw new Error("Invalid // @run_code: pragma: expected a JSON object with 'description'");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(pragmaBody);
  } catch (error) {
    throw new Error(
      `Invalid // @run_code: pragma JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid // @run_code: pragma: expected a JSON object");
  }

  const record = parsed as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "description" && key !== "timeout") {
      throw new Error(`Invalid // @run_code: pragma: unknown field '${key}'`);
    }
  }

  return validateRunCodeObject(record, rest, "// @run_code: pragma");
}

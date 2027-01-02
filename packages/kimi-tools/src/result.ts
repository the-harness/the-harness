import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveKimiDataDir } from "./dataDir.ts";
import { TextBlock, ThinkingBlock, type ContentBlock, type ToolCallId } from "@harness/llm";
import { codePointBoundaryStart, sliceOnCodePointBoundary, splitLinesKeepingEndings } from "./text.ts";

export const DEFAULT_TOOL_RESULT_MAX_CHARS = 50_000;
const DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS = 10_000_000;
const TOOL_RESULT_PREVIEW_HEAD_CHARS = 4_096;
const TOOL_RESULT_PREVIEW_TAIL_CHARS = 1_024;
const TOOL_RESULT_MAX_LINE_CHARS = 2_000;
const TRUNCATION_MARKER = "[...truncated]";

const TOOL_ERROR_STATUS = "<system>ERROR: Tool execution failed.</system>";
const TOOL_EMPTY_STATUS = "<system>Tool output is empty.</system>";
const TOOL_EMPTY_ERROR_STATUS = "<system>ERROR: Tool execution failed. Tool output is empty.</system>";
const TOOL_OUTPUT_EMPTY_TEXT = "Tool output is empty.";

/** Kimi Code's Read has its own limit and bypasses result-file truncation. */
const SPILL_EXEMPT_TOOL_NAMES = new Set(["Read"]);

const WALL_TIME_TOOL_NAMES = new Set([
  "Agent",
  "AgentSwarm",
  "Bash",
  "FetchURL",
  "Glob",
  "Grep",
  "WebSearch",
]);

export function shouldRenderWallTime(toolName: string): boolean {
  return WALL_TIME_TOOL_NAMES.has(toolName) || toolName.startsWith("mcp__");
}

export interface ToolResultRenderOptions {
  readonly toolName: string;
  readonly toolCallId: ToolCallId;
  readonly isError: boolean;
  readonly durationMs?: number;
}

export async function renderToolResultForModel(
  blocks: readonly ContentBlock[],
  options: ToolResultRenderOptions,
  spillDir: string,
): Promise<ContentBlock[]> {
  const truncated = SPILL_EXEMPT_TOOL_NAMES.has(options.toolName)
    ? [...blocks]
    : await truncateForModel(blocks, options, spillDir);
  const rendered = renderStatus(truncated, options.isError);
  if (!shouldRenderWallTime(options.toolName) || options.durationMs === undefined) {
    return rendered;
  }
  const header = `Wall time: ${(options.durationMs / 1000).toFixed(3)} seconds`;
  const first = rendered[0];
  if (first instanceof TextBlock) return [TextBlock.create({ text: `${header}\n${first.text}` }), ...rendered.slice(1)];
  return [TextBlock.create({ text: header }), ...rendered];
}

function renderStatus(blocks: readonly ContentBlock[], isError: boolean): ContentBlock[] {
  const single = blocks.length === 1 && blocks[0] instanceof TextBlock ? blocks[0].text : undefined;
  if (single !== undefined) {
    if (isError) {
      return [
        TextBlock.create({
          text: single.length === 0 ? TOOL_EMPTY_ERROR_STATUS : `${TOOL_ERROR_STATUS}\n${single}`,
        }),
      ];
    }
    return [
      TextBlock.create({
        text: isEmptyOutputText(single) ? TOOL_EMPTY_STATUS : single,
      }),
    ];
  }
  const isEmpty = blocks.every(
    (block) => block instanceof TextBlock && block.text.trim().length === 0,
  );
  if (isEmpty) return [TextBlock.create({ text: isError ? TOOL_EMPTY_ERROR_STATUS : TOOL_EMPTY_STATUS })];
  if (isError) return [TextBlock.create({ text: TOOL_ERROR_STATUS }), ...blocks];
  return [...blocks];
}

function isEmptyOutputText(output: string): boolean {
  const trimmed = output.trim();
  return trimmed.length === 0 || trimmed === TOOL_OUTPUT_EMPTY_TEXT;
}

interface ShapedOutput {
  readonly blocks: ContentBlock[];
  readonly textChars: number;
  readonly hasMedia: boolean;
}

async function truncateForModel(
  blocks: readonly ContentBlock[],
  options: ToolResultRenderOptions,
  spillDir: string,
): Promise<ContentBlock[]> {
  const rawText = persistableText(blocks);
  if (rawText.length <= DEFAULT_TOOL_RESULT_MAX_CHARS) return [...blocks];

  const retainedText =
    rawText.length <= DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS
      ? rawText
      : sliceOnCodePointBoundary(rawText, DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS);
  const shaped = shapeOutput(blocks);
  const totalChars = rawText.length;

  const outputPath = await saveToolResult(spillDir, options.toolName, options.toolCallId, retainedText);
  if (outputPath === undefined) {
    return mergePointer(
      shaped,
      renderUnpersistedToolResult(options, retainedText, totalChars),
    );
  }
  if (shaped.textChars <= DEFAULT_TOOL_RESULT_MAX_CHARS) {
    return appendToOutput(
      shaped.blocks,
      renderAppendedSpillPointer(outputPath, retainedText.length, totalChars, shaped.hasMedia),
    );
  }
  return mergePointer(
    shaped,
    renderPersistedToolResult(options, retainedText, outputPath, retainedText.length, totalChars, shaped.hasMedia),
  );
}

function shapeOutput(blocks: readonly ContentBlock[]): ShapedOutput {
  const shaped: ContentBlock[] = [];
  let textChars = 0;
  let hasMedia = false;
  for (const block of blocks) {
    if (block instanceof TextBlock) {
      const text = shapeStringPerLine(block.text);
      shaped.push(TextBlock.create({ text }));
      textChars += text.length;
      continue;
    }
    if (block instanceof ThinkingBlock) {
      textChars += block.thinking.length + (block.signature?.length ?? 0);
    } else {
      hasMedia = true;
    }
    shaped.push(block);
  }
  return { blocks: shaped, textChars, hasMedia };
}

function shapeStringPerLine(text: string): string {
  return splitLinesKeepingEndings(text)
    .map((line) => {
      if (line.length <= TOOL_RESULT_MAX_LINE_CHARS) return line;
      const lineBreak = /[\r\n]+$/.exec(line)?.[0] ?? "";
      const suffix = TRUNCATION_MARKER + lineBreak;
      const budget = Math.max(TOOL_RESULT_MAX_LINE_CHARS, suffix.length) - suffix.length;
      return sliceOnCodePointBoundary(line, budget) + suffix;
    })
    .join("");
}

function persistableText(blocks: readonly ContentBlock[]): string {
  let text = "";
  for (const block of blocks) {
    if (block instanceof TextBlock) text += block.text;
    else if (block instanceof ThinkingBlock) text += block.thinking;
  }
  return text;
}

async function saveToolResult(
  spillDir: string,
  toolName: string,
  toolCallId: ToolCallId,
  text: string,
): Promise<string | undefined> {
  try {
    await mkdir(spillDir, { recursive: true });
    const path = join(spillDir, `${safeToolResultFileStem(toolName, toolCallId)}-${randomUUID()}.txt`);
    await writeFile(path, text, "utf8");
    return path;
  } catch {
    return undefined;
  }
}

function safeToolResultFileStem(toolName: string, toolCallId: ToolCallId): string {
  const label = `${toolName}-${toolCallId}`
    .replaceAll(/[^a-zA-Z0-9._-]+/g, "_")
    .replaceAll(/^_+|_+$/g, "")
    .slice(0, 80);
  return label || "tool-result";
}

function appendToOutput(blocks: readonly ContentBlock[], note: string): ContentBlock[] {
  const last = blocks.at(-1);
  if (last instanceof TextBlock) {
    const prefix = last.text.length === 0 || last.text.endsWith("\n") ? "" : "\n";
    return [...blocks.slice(0, -1), TextBlock.create({ text: `${last.text}${prefix}${note}` })];
  }
  return [...blocks, TextBlock.create({ text: note })];
}

function mergePointer(shaped: ShapedOutput, pointer: string): ContentBlock[] {
  const media = shaped.blocks.filter((block) => !(block instanceof TextBlock) && !(block instanceof ThinkingBlock));
  return [TextBlock.create({ text: pointer }), ...media];
}

function renderAppendedSpillPointer(
  outputPath: string,
  preservedChars: number,
  totalChars: number,
  hasMedia: boolean,
): string {
  const firstLine =
    totalChars > preservedChars
      ? `[Per-line truncation occurred; only the first ${String(preservedChars)} characters (of ${String(totalChars)}) were saved to a file.`
      : hasMedia
        ? "[Per-line truncation occurred; the complete text output was saved to a file (media parts stay attached to this result)."
        : "[Per-line truncation occurred; the complete output was saved to a file.";
  return [
    firstLine,
    `output_path: ${outputPath}`,
    "next_step: Use Read with output_path to page through the saved output, or Grep to search it.]",
  ].join("\n");
}

function renderPersistedToolResult(
  options: ToolResultRenderOptions,
  previewText: string,
  outputPath: string,
  preservedChars: number,
  totalChars: number,
  hasMedia: boolean,
): string {
  const partial = preservedChars < totalChars;
  const lines = [
    partial
      ? `Tool output exceeded ${String(DEFAULT_TOOL_RESULT_MAX_CHARS)} characters; the first ${String(preservedChars)} characters (of ${String(totalChars)}) were saved to a file.`
      : hasMedia
        ? `Tool output exceeded ${String(DEFAULT_TOOL_RESULT_MAX_CHARS)} characters; the full text output was saved to a file (media parts stay attached to this result).`
        : `Tool output exceeded ${String(DEFAULT_TOOL_RESULT_MAX_CHARS)} characters; the full output was saved to a file.`,
    `tool_name: ${options.toolName}`,
    `tool_call_id: ${options.toolCallId}`,
    partial
      ? `output_size_chars: ${String(totalChars)} (only the first ${String(preservedChars)} characters were preserved)`
      : `output_size_chars: ${String(totalChars)}`,
  ];
  if (preservedChars === previewText.length) {
    lines.push(`output_size_bytes: ${String(Buffer.byteLength(previewText, "utf8"))}`);
  }
  lines.push(
    `output_path: ${outputPath}`,
    "next_step: Use Read with output_path to page through the saved output, or Grep to search it.",
  );
  appendPreviewLines(lines, previewText);
  return lines.join("\n");
}

function renderUnpersistedToolResult(
  options: ToolResultRenderOptions,
  previewText: string,
  totalChars: number,
): string {
  const lines = [
    `Tool output exceeded ${String(DEFAULT_TOOL_RESULT_MAX_CHARS)} characters and could not be saved to a file; only this preview is available.`,
    `tool_name: ${options.toolName}`,
    `tool_call_id: ${options.toolCallId}`,
    `output_size_chars: ${String(totalChars)}`,
  ];
  appendPreviewLines(lines, previewText);
  return lines.join("\n");
}

function appendPreviewLines(lines: string[], previewText: string): void {
  const head = sliceOnCodePointBoundary(previewText, TOOL_RESULT_PREVIEW_HEAD_CHARS);
  const tailStart = codePointBoundaryStart(
    previewText,
    Math.max(head.length, previewText.length - TOOL_RESULT_PREVIEW_TAIL_CHARS),
  );
  const tail = previewText.slice(tailStart);
  lines.push("", `[preview: chars [0, ${String(head.length)})]`, head);
  if (tail === "") return;
  if (tailStart > head.length) {
    lines.push("", `[elided: chars [${String(head.length)}, ${String(tailStart)})]`);
  }
  lines.push("", `[preview: chars [${String(tailStart)}, ${String(previewText.length)})]`, tail);
}

export const DEFAULT_TOOL_RESULTS_DIR = resolveKimiDataDir("tool-results");

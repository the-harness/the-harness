// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { normalize, sep } from "node:path";
import { defineSetup, inject } from "@harness/di";
import { OsFsPath, type FsGrepMatch, type FsService } from "@harness/fs";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { isSensitiveFile, useKimiFsTarget } from "./path.ts";
import { kimiTool } from "./tool.ts";

/** Verbatim model-facing text for Grep from `references/kimi-code`, escaped only for template literals. */
const GREP_DESCRIPTION = `Search file contents using regular expressions (powered by ripgrep).

Use Grep to find unknown content or file locations; use Read directly when inspecting a known file's contents. Do not run \`grep\` or \`rg\` via shell: they bypass workspace policy, output limits, and sensitive-file filtering.

Write patterns in ripgrep regex syntax, which differs from POSIX \`grep\` syntax. For example, braces are special, so escape them as \`\\{\` to match a literal \`{\`.

Hidden files are searched by default.
`;

export const grepParameters = z.object({
  pattern: z.string().describe("Regular expression to search for."),
  path: z
    .string()
    .optional()
    .describe(
      "File or directory to search. Accepts an absolute path, or a path relative to the current working directory. Omit to search the current working directory. Use Read instead when you already know a concrete file path and need its contents.",
    ),
  glob: z
    .string()
    .optional()
    .describe(
      "Optional glob filter for which files to search, e.g. `*.ts`. Matched against each file's full absolute path, so a path-anchored pattern like `src/**/*.ts` silently matches nothing — use a basename pattern (`*.ts`), or anchor with `**/` (`**/src/**/*.ts`). To scope the search to a directory, use `path` instead.",
    ),
  type: z
    .string()
    .optional()
    .describe(
      "Optional ripgrep file type filter, such as ts or py. Prefer this over `glob` when filtering by language or file kind: it is more efficient and less error-prone than an equivalent glob pattern.",
    ),
  output_mode: z
    .enum(["content", "files_with_matches", "count_matches"])
    .optional()
    .describe(
      "Shape of the result. `content` shows matching lines (honors `-A`, `-B`, `-C`, `-n`, and `head_limit`); `files_with_matches` shows only the paths of files that contain a match, most-recently-modified first (honors `head_limit`); `count_matches` shows per-file match counts as `path:count` lines, preceded by an aggregate total line. Defaults to `files_with_matches`.",
    ),
  "-i": z.boolean().optional().describe("Perform a case-insensitive search. Defaults to false."),
  "-n": z
    .boolean()
    .optional()
    .describe(
      "Prefix each matching line with its line number. Applies only when `output_mode` is `content`. Defaults to true.",
    ),
  "-A": z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Number of lines to show after each match. Applies only when `output_mode` is `content`.",
    ),
  "-B": z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Number of lines to show before each match. Applies only when `output_mode` is `content`.",
    ),
  "-C": z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Number of lines to show before and after each match. Applies only when `output_mode` is `content`; takes precedence over `-A` and `-B`.",
    ),
  head_limit: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Limit output to the first N lines/entries after offset. Defaults to 250. Pass 0 for unlimited.",
    ),
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Number of leading lines/entries to skip before applying `head_limit`. Use it together with `head_limit` to page through large result sets. Defaults to 0.",
    ),
  multiline: z
    .boolean()
    .optional()
    .describe(
      "Enable multiline matching, where the pattern can span line boundaries and `.` also matches newlines. Defaults to false.",
    ),
  include_ignored: z
    .boolean()
    .optional()
    .describe(
      "Also search files excluded by ignore files such as `.gitignore`, `.ignore`, and `.rgignore` (for example `node_modules` or build outputs). Sensitive files (such as `.env`) remain filtered out for safety. VCS metadata directories (`.git` and similar) are always skipped, even when this is true. Defaults to false.",
    ),
});

type GrepMode = "content" | "files_with_matches" | "count_matches";

type ParsedGrepLine =
  | { readonly kind: "record"; readonly filePath: string; readonly payload: string }
  | { readonly kind: "separator" }
  | { readonly kind: "legacy"; readonly text: string };

interface RunRgResult {
  readonly kind: "result";
  readonly exitCode: number;
  readonly stdoutText: string;
  readonly stderrText: string;
  readonly bufferTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly timedOut: boolean;
}

type RunRgOutcome = RunRgResult | { readonly kind: "aborted" };

const RG_MAX_COLUMNS = 500;
const DEFAULT_HEAD_LIMIT = 250;
const MTIME_STAT_CONCURRENCY = 32;
const DEFAULT_TIMEOUT_MS = 20_000;
const SIGTERM_GRACE_MS = 5_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const IS_WIN32 = process.platform === "win32";

const VCS_DIRECTORIES = [".git", ".svn", ".hg", ".bzr", ".jj", ".sl"] as const;
const SENSITIVE_KEY_BASENAMES = ["id_rsa", "id_ed25519", "id_ecdsa"] as const;
const SENSITIVE_DOT_VARIANT_SUFFIXES = [
  ".bak",
  ".backup",
  ".copy",
  ".disabled",
  ".key",
  ".old",
  ".orig",
  ".pem",
  ".save",
  ".tmp",
] as const;
const SENSITIVE_GLOBS = [
  "**/.env",
  ...SENSITIVE_KEY_BASENAMES.flatMap((name) => [
    `**/${name}`,
    `**/${name}[-_]*`,
    ...SENSITIVE_DOT_VARIANT_SUFFIXES.map((suffix) => `**/${name}${suffix}`),
  ]),
  "**/.aws/credentials",
  "**/.aws/credentials/**",
  "**/.gcp/credentials",
  "**/.gcp/credentials/**",
];

const CONTENT_LINE_RE = /^(.*?)([:-])(\d+)\2/;

function matchesToParsedLines(
  matches: readonly FsGrepMatch<OsFsPath>[],
  mode: GrepMode,
): ParsedGrepLine[] {
  if (mode === "files_with_matches") {
    const seen = new Set<string>();
    const out: ParsedGrepLine[] = [];
    for (const m of matches) {
      if (m.isContext) continue;
      if (seen.has(m.path.path)) continue;
      seen.add(m.path.path);
      out.push({ kind: "record", filePath: m.path.path, text: m.path.path });
    }
    return out;
  }
  if (mode === "count_matches") {
    const counts = new Map<string, number>();
    for (const m of matches) {
      if (m.isContext) continue;
      counts.set(m.path.path, (counts.get(m.path.path) ?? 0) + 1);
    }
    return [...counts.entries()].map(([filePath, count]) => ({
      kind: "record",
      filePath,
      text: String(count),
    }));
  }
  return matches.map((m) => ({
    kind: "record",
    filePath: m.path.path,
    lineNumber: String(m.lineNumber),
    separator: m.isContext ? "-" : ":",
    text: m.text,
  }));
}

export const useGrepTool = defineSetup(() => {
  const { fs, cwdPath: cwd, resolvePath } = useKimiFsTarget();
  inject(ToolCallService).useTool(
    kimiTool({
      name: "Grep",
      description: GREP_DESCRIPTION,
      parameters: grepParameters,
      async execute(args, ctx) {
        const workspaceDir = cwd.path;
        const searchPath = args.path === undefined ? cwd : resolvePath(args.path, "search");
        if (ctx.abortSignal.aborted) throw new Error("Aborted before search started");

        const mode: GrepMode = args.output_mode ?? "files_with_matches";
        const beforeContext =
          mode === "content" ? (args["-C"] ?? args["-B"]) : undefined;
        const afterContext =
          mode === "content" ? (args["-C"] ?? args["-A"]) : undefined;

        const result = await fs.grep(
          searchPath,
          {
            pattern: args.pattern,
            hidden: true,
            ...(args.glob !== undefined ? { glob: args.glob } : {}),
            ...(args.type !== undefined ? { type: args.type } : {}),
            ...(args["-i"] ? { ignoreCase: true } : {}),
            ...(args.multiline ? { multiline: true } : {}),
            ...(args.include_ignored ? { includeIgnored: true } : {}),
            ...(beforeContext !== undefined ? { beforeContext } : {}),
            ...(afterContext !== undefined ? { afterContext } : {}),
          },
          ctx.abortSignal,
        );
        if (ctx.abortSignal.aborted) throw new Error("Grep aborted");

        const rawLines = matchesToParsedLines(result.matches as readonly FsGrepMatch<OsFsPath>[], mode);
        const filteredSensitive = new Set<string>();
        const keptLines = filterSensitiveLines(rawLines, mode, filteredSensitive);
        const orderedLines =
          mode === "files_with_matches"
            ? await sortFilesWithMatchesByMtime(fs, cwd, keptLines, ctx.abortSignal)
            : keptLines;

        const offset = args.offset ?? 0;
        const headLimit = args.head_limit ?? DEFAULT_HEAD_LIMIT;
        const afterOffset = offset > 0 ? orderedLines.slice(offset) : orderedLines;
        const limitActive = headLimit > 0;
        const limited = limitActive ? afterOffset.slice(0, headLimit) : afterOffset;
        const paginationTruncated = limitActive && afterOffset.length > headLimit;

        const headerLines: string[] = [];
        const messages: string[] = [];
        if (filteredSensitive.size > 0) {
          const displayedFilteredPaths = [...filteredSensitive].map((path) =>
            relativizeIfUnder(path, workspaceDir),
          );
          messages.push(
            `Filtered ${String(filteredSensitive.size)} sensitive file(s): ${displayedFilteredPaths.join(", ")}`,
          );
        }
        if (mode === "count_matches" && orderedLines.length > 0) {
          headerLines.push(formatCountSummary(orderedLines, filteredSensitive.size > 0));
        }
        if (paginationTruncated) {
          const total = afterOffset.length + offset;
          const nextOffset = offset + headLimit;
          const paginationNotice = `Results truncated to ${String(headLimit)} lines (total: ${String(total)}). Use offset=${String(nextOffset)} to see more.`;
          if (mode === "count_matches") headerLines.push(paginationNotice);
          else messages.push(paginationNotice);
        }

        const contentIncludesLineNumbers = mode === "content" && args["-n"] !== false;
        const displayedLines = limited.map((line) =>
          formatDisplayLine(line, mode, workspaceDir, contentIncludesLineNumbers),
        );
        const contentBody = displayedLines.join("\n");
        const visibleBody =
          orderedLines.length === 0 && filteredSensitive.size > 0
            ? "No non-sensitive matches found"
            : contentBody;
        const emptyResultMessage =
          SENSITIVE_GLOBS.length > 0 ? "No non-sensitive matches found" : "No matches found";
        const body =
          visibleBody === "" && headerLines.length === 0 && messages.length === 0
            ? emptyResultMessage
            : visibleBody;
        const text = [...headerLines, body, ...messages]
          .filter((part) => part !== "")
          .join("\n");
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text })],
        });
      },
    }));
});

async function mapWithConcurrency<T, U>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  mapper: (item: T, index: number) => Promise<U>,
): Promise<U[]> {
  if (signal.aborted) throw new Error("Grep aborted");
  if (items.length === 0) return [];
  const results = new Array<U>(items.length);
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        if (signal.aborted) return;
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) return;
        results[index] = await mapper(items[index] as T, index);
      }
    }),
  );
  if (signal.aborted) throw new Error("Grep aborted");
  return results;
}

async function sortFilesWithMatchesByMtime(
  fs: FsService,
  cwd: OsFsPath,
  lines: readonly ParsedGrepLine[],
  signal: AbortSignal,
): Promise<ParsedGrepLine[]> {
  const entries = await mapWithConcurrency(
    lines,
    MTIME_STAT_CONCURRENCY,
    signal,
    async (line, index) => {
      const path =
        line.kind === "record" ? line.filePath : line.kind === "legacy" ? line.text : undefined;
      let mtime = 0;
      if (path !== undefined) {
        try {
          const target = OsFsPath.create({
            harnessId: cwd.harnessId,
            ...(cwd.executorId !== undefined ? { executorId: cwd.executorId } : {}),
            path,
          });
          mtime = Math.trunc((await fs.stat(target, signal)).mtimeMs / 1000);
        } catch {
          mtime = 0;
        }
      }
      return { line, mtime, index };
    },
  );
  entries.sort((a, b) => b.mtime - a.mtime || a.index - b.index);
  return entries.map((entry) => entry.line);
}

function buildRgArgs(
  rgPath: string,
  args: z.infer<typeof grepParameters>,
  searchPaths: readonly string[],
  singleThreaded = false,
): string[] {
  const cmd: string[] = [rgPath];
  if (singleThreaded) cmd.push("-j", "1");
  cmd.push("--hidden");
  const mode: GrepMode = args.output_mode ?? "files_with_matches";
  if (mode !== "content") cmd.push("--max-columns", String(RG_MAX_COLUMNS));
  cmd.push("--null");
  for (const dir of VCS_DIRECTORIES) cmd.push("--glob", `!${dir}`);

  if (mode === "files_with_matches") {
    cmd.push("-l");
  } else if (mode === "count_matches") {
    cmd.push("--count-matches", "--with-filename");
  }

  if (args["-i"]) cmd.push("-i");
  if (mode === "content") {
    cmd.push("--with-filename");
    if (args["-n"] !== false) cmd.push("-n");
    else cmd.push("--field-context-separator", ":");
    if (args["-C"] !== undefined) {
      cmd.push("-C", String(args["-C"]));
    } else {
      if (args["-A"] !== undefined) cmd.push("-A", String(args["-A"]));
      if (args["-B"] !== undefined) cmd.push("-B", String(args["-B"]));
    }
  }
  if (args.glob !== undefined) cmd.push("--glob", args.glob);
  if (args.type !== undefined) cmd.push("--type", args.type);
  if (args.multiline) cmd.push("-U", "--multiline-dotall");
  if (args.include_ignored) cmd.push("--no-ignore");
  for (const glob of SENSITIVE_GLOBS) cmd.push("--glob", `!${glob}`);

  cmd.push("--", args.pattern, ...searchPaths);
  return cmd;
}

function splitRgLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines.map((line) => stripTrailingCarriageReturn(line));
}

function parseRipgrepOutput(text: string, mode: GrepMode): ParsedGrepLine[] {
  if (text === "") return [];
  if (!text.includes("\0")) {
    return splitRgLines(text).map((line) =>
      mode === "content" && line === "--" ? { kind: "separator" } : { kind: "legacy", text: line },
    );
  }

  if (mode === "files_with_matches") {
    return text
      .split("\0")
      .map((filePath) => stripTrailingCarriageReturn(filePath))
      .filter((filePath) => filePath !== "")
      .map((filePath) => ({ kind: "record", filePath, payload: "" }));
  }

  const records: ParsedGrepLine[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (text[cursor] === "\n") {
      cursor += 1;
      continue;
    }
    if (text.startsWith("--\r\n", cursor)) {
      records.push({ kind: "separator" });
      cursor += 4;
      continue;
    }
    if (text.startsWith("--\n", cursor)) {
      records.push({ kind: "separator" });
      cursor += 3;
      continue;
    }

    const nulIndex = text.indexOf("\0", cursor);
    if (nulIndex < 0) {
      const tail = stripTrailingCarriageReturn(text.slice(cursor));
      if (tail !== "") records.push({ kind: "legacy", text: tail });
      break;
    }

    const lineEnd = text.indexOf("\n", nulIndex + 1);
    const payloadEnd = lineEnd >= 0 ? lineEnd : text.length;
    const filePath = text.slice(cursor, nulIndex);
    const payload = stripTrailingCarriageReturn(text.slice(nulIndex + 1, payloadEnd));
    records.push({ kind: "record", filePath, payload });
    cursor = lineEnd >= 0 ? lineEnd + 1 : text.length;
  }
  return records;
}

function formatDisplayLine(
  line: ParsedGrepLine,
  mode: GrepMode,
  workspaceDir: string,
  contentIncludesLineNumbers: boolean,
): string {
  if (line.kind === "separator") return "--";
  if (line.kind === "record") {
    const displayPath = relativizeIfUnder(line.filePath, workspaceDir);
    if (mode === "files_with_matches") return displayPath;
    if (mode === "count_matches") return `${displayPath}:${line.payload}`;
    const separator = contentIncludesLineNumbers ? contentPayloadPathSeparator(line.payload) : ":";
    return `${displayPath}${separator}${line.payload}`;
  }

  const text = line.text;
  if (mode === "files_with_matches") return relativizeIfUnder(text, workspaceDir);
  if (mode === "count_matches") {
    const idx = text.lastIndexOf(":");
    if (idx <= 0) return text;
    return relativizeIfUnder(text.slice(0, idx), workspaceDir) + text.slice(idx);
  }

  const filePath = extractContentFilePath(text);
  if (filePath !== undefined) {
    return relativizeIfUnder(filePath, workspaceDir) + text.slice(filePath.length);
  }
  return text;
}

function omitIncompleteTrailingRecord(text: string, mode: GrepMode): string {
  if (!text.includes("\0")) return omitIncompleteTrailingLine(text);
  if (mode === "files_with_matches") {
    const lastNul = text.lastIndexOf("\0");
    return lastNul >= 0 ? text.slice(0, lastNul + 1) : "";
  }

  let cursor = 0;
  let lastCompleteEnd = 0;
  while (cursor < text.length) {
    if (text[cursor] === "\n") {
      cursor += 1;
      lastCompleteEnd = cursor;
      continue;
    }
    if (text.startsWith("--\r\n", cursor)) {
      cursor += 4;
      lastCompleteEnd = cursor;
      continue;
    }
    if (text.startsWith("--\n", cursor)) {
      cursor += 3;
      lastCompleteEnd = cursor;
      continue;
    }

    const nulIndex = text.indexOf("\0", cursor);
    if (nulIndex < 0) break;
    const lineEnd = text.indexOf("\n", nulIndex + 1);
    if (lineEnd < 0) break;
    cursor = lineEnd + 1;
    lastCompleteEnd = cursor;
  }
  return text.slice(0, lastCompleteEnd);
}

function omitIncompleteTrailingLine(text: string): string {
  const lastNewline = text.lastIndexOf("\n");
  return lastNewline >= 0 ? text.slice(0, lastNewline) : "";
}

function formatRipgrepError(
  exitCode: number,
  stderrText: string,
  stderrTruncated: boolean,
): string {
  const stderr = stderrText.trim();
  if (stderr.length === 0) {
    return `Failed to grep: ripgrep exited with code ${String(exitCode)}`;
  }
  const summary = summarizeRipgrepStderr(stderr);
  const lines = [`Failed to grep: ${summary}`, "", "ripgrep stderr:", stderr];
  if (stderrTruncated) lines.push(`[stderr truncated at ${String(MAX_OUTPUT_BYTES)} bytes]`);
  return lines.join("\n");
}

function summarizeRipgrepStderr(stderr: string): string {
  const lines = splitRgLines(stderr)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const errorLine = lines.findLast((line) => line.toLowerCase().startsWith("error:"));
  return errorLine ?? lines.at(-1) ?? "ripgrep error";
}

function filterSensitiveLines(
  lines: readonly ParsedGrepLine[],
  mode: GrepMode,
  filteredPaths: Set<string>,
): ParsedGrepLine[] {
  const kept: ParsedGrepLine[] = [];
  for (const line of lines) {
    if (line.kind === "separator") {
      kept.push(line);
      continue;
    }
    const filePath = parsedFilePath(line, mode);
    if (filePath !== undefined && isSensitiveFile(filePath)) {
      filteredPaths.add(filePath);
      continue;
    }
    kept.push(line);
  }
  return mode === "content" ? normalizeContextSeparators(kept) : kept;
}

function normalizeContextSeparators(lines: readonly ParsedGrepLine[]): ParsedGrepLine[] {
  const normalized: ParsedGrepLine[] = [];
  for (const line of lines) {
    if (
      line.kind === "separator" &&
      (normalized.length === 0 || normalized.at(-1)?.kind === "separator")
    ) {
      continue;
    }
    normalized.push(line);
  }
  while (normalized.length > 0 && normalized.at(-1)?.kind === "separator") normalized.pop();
  return normalized;
}

function parsedFilePath(line: ParsedGrepLine, mode: GrepMode): string | undefined {
  if (line.kind === "record") return normalize(line.filePath);
  if (line.kind === "separator") return undefined;
  const text = line.text;
  if (mode === "files_with_matches") return normalize(text);
  if (mode === "count_matches") {
    const idx = text.lastIndexOf(":");
    return idx > 0 ? normalize(text.slice(0, idx)) : normalize(text);
  }
  return extractContentFilePath(text);
}

function extractContentFilePath(line: string): string | undefined {
  const match = CONTENT_LINE_RE.exec(line);
  if (match?.[1] !== undefined) return normalize(match[1]);

  const separatorIndex = noLineNumberContentSeparatorIndex(line);
  return separatorIndex > 0 ? normalize(line.slice(0, separatorIndex)) : undefined;
}

function noLineNumberContentSeparatorIndex(line: string): number {
  const searchFrom = IS_WIN32 && /^[A-Za-z]:/.test(line) ? 2 : 0;
  return line.indexOf(":", searchFrom);
}

function contentPayloadPathSeparator(payload: string): ":" | "-" {
  const match = /^(\d+)([:-])/.exec(payload);
  return match?.[2] === "-" ? "-" : ":";
}

function stripTrailingCarriageReturn(value: string): string {
  return value.endsWith("\r") ? value.slice(0, -1) : value;
}

function formatCountSummary(lines: readonly ParsedGrepLine[], redactedSensitive: boolean): string {
  let totalMatches = 0;
  let totalFiles = 0;
  for (const line of lines) {
    const rawCount =
      line.kind === "record"
        ? line.payload
        : line.kind === "legacy"
          ? countPayloadFromLegacyLine(line.text)
          : undefined;
    if (rawCount === undefined) continue;
    const count = Number(rawCount);
    if (!Number.isSafeInteger(count) || count < 0) continue;
    totalMatches += count;
    totalFiles += 1;
  }
  const occurrenceWord = totalMatches === 1 ? "occurrence" : "occurrences";
  const fileWord = totalFiles === 1 ? "file" : "files";
  const scope = redactedSensitive ? "total non-sensitive" : "total";
  return `Found ${String(totalMatches)} ${scope} ${occurrenceWord} across ${String(totalFiles)} ${fileWord}.`;
}

function countPayloadFromLegacyLine(line: string): string | undefined {
  const idx = line.lastIndexOf(":");
  return idx > 0 ? line.slice(idx + 1) : undefined;
}

function comparablePath(path: string): string {
  return IS_WIN32 ? path.toLowerCase() : path;
}

function relativizeIfUnder(candidate: string, base: string): string {
  const normCandidate = normalize(candidate);
  const normBase = normalize(base);
  const comparableCandidate = comparablePath(normCandidate);
  const comparableBase = comparablePath(normBase);
  if (comparableCandidate === comparableBase) return ".";
  const prefix = comparableBase.endsWith(sep) ? comparableBase : comparableBase + sep;
  if (comparableCandidate.startsWith(prefix)) return normCandidate.slice(prefix.length);
  return normCandidate;
}

function formatSpawnError(error: unknown): string {
  if (isNotFound(error)) return rgUnavailableMessage(error);
  return error instanceof Error ? error.message : String(error);
}

function rgUnavailableMessage(cause: unknown): string {
  const detail =
    cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "unknown error";
  const binary = IS_WIN32 ? "rg.exe" : "rg";
  return (
    "ripgrep (rg) is not available and the automatic bootstrap failed.\n" +
    "\n" +
    `Error: ${detail}\n` +
    "\n" +
    "Fix options:\n" +
    "  macOS:   brew install ripgrep\n" +
    "  Ubuntu:  sudo apt-get install ripgrep\n" +
    "  Other:   https://github.com/BurntSushi/ripgrep#installation\n" +
    "\n" +
    `Alternatively, drop a static rg binary at ${join(homedir(), ".kimi-code", "bin", binary)}`
  );
}

function isNotFound(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function runRgOnce(rgArgs: readonly string[], signal: AbortSignal): Promise<RunRgOutcome> {
  const [command, ...args] = rgArgs;
  if (command === undefined) return Promise.reject(new Error("rg arguments are empty"));
  if (signal.aborted) return Promise.resolve({ kind: "aborted" });

  return new Promise<RunRgOutcome>((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let bufferTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let aborted = false;
    let killing = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    const killChild = (): void => {
      if (killing) return;
      killing = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, SIGTERM_GRACE_MS);
      killTimer.unref();
    };
    const onAbort = (): void => {
      aborted = true;
      killChild();
    };
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, DEFAULT_TIMEOUT_MS);
    const cleanup = (): void => {
      clearTimeout(timeoutTimer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      signal.removeEventListener("abort", onAbort);
    };

    child.stdout.on("data", (chunk: Buffer) => {
      if (bufferTruncated) return;
      if (stdoutBytes + chunk.length > MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
        if (remaining > 0) stdout.push(chunk.subarray(0, remaining));
        stdoutBytes = MAX_OUTPUT_BYTES;
        bufferTruncated = true;
        killChild();
        return;
      }
      stdout.push(chunk);
      stdoutBytes += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrTruncated) return;
      if (stderrBytes + chunk.length > MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stderrBytes;
        if (remaining > 0) stderr.push(chunk.subarray(0, remaining));
        stderrBytes = MAX_OUTPUT_BYTES;
        stderrTruncated = true;
        return;
      }
      stderr.push(chunk);
      stderrBytes += chunk.length;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (aborted) {
        resolvePromise({ kind: "aborted" });
        return;
      }
      resolvePromise({
        kind: "result",
        exitCode: code ?? 0,
        stdoutText: Buffer.concat(stdout).toString("utf8"),
        stderrText: Buffer.concat(stderr).toString("utf8"),
        bufferTruncated,
        stderrTruncated,
        timedOut,
      });
    });

    try {
      child.stdin.end();
    } catch {
    }
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

function shouldRetryRipgrepEagain(result: RunRgResult): boolean {
  return (
    result.exitCode !== 0 &&
    result.exitCode !== 1 &&
    !result.timedOut &&
    !result.bufferTruncated &&
    (result.stderrText.includes("os error 11") ||
      result.stderrText.includes("Resource temporarily unavailable"))
  );
}

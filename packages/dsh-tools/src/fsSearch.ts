import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { DshSpillService } from "@harness/dsh-spill";
import { dshTool } from "@harness/dsh-tool";
import { ExecutorTarget, resolveToolPath } from "@harness/executor-manager";
import { FsService, OsFsPath, type FsExecutorId } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";

function useDshSearchTarget() {
  const fs = inject(FsService);
  const harnessId = inject(HarnessIdentityService).id;
  const target = optionalInject(ExecutorTarget);
  const cwd = target ? target.cwd : inject(CwdService).cwd;
  const cwdPath = OsFsPath.create({
    harnessId,
    ...(target && target.executorId !== "local"
      ? { executorId: target.executorId as FsExecutorId }
      : {}),
    path: cwd,
  });
  return { fs, cwdPath };
}

const GLOB_MAX_RESULTS = 100;
const GREP_MAX_MATCHES = 250;
const GREP_MAX_LINE_BYTES = 2000;

export const globParameters = z.object({
  pattern: z
    .string()
    .describe(
      'Glob pattern to match file paths against (e.g. "**/*.ts", "src/**/*.test.js"). A pattern with no "/" matches the basename at any depth, so "*" and "*.ts" both search the whole tree; include a separator to anchor the depth.',
    ),
  path: z
    .string()
    .optional()
    .describe(
      "Directory to search in. Defaults to the session workspace; a relative path resolves against it.",
    ),
});

export const grepParameters = z.object({
  pattern: z.string().describe("Regular expression to search for (ripgrep syntax)."),
  path: z
    .string()
    .optional()
    .describe(
      "File or directory to search. Defaults to the session workspace; a relative path resolves against it.",
    ),
  include: z
    .string()
    .optional()
    .describe(
      'One glob filter for which files to search (e.g. "*.ts", "*.{js,jsx}"). Not a list; negation is not supported.',
    ),
});

function resolveSearchTarget(cwd: OsFsPath, rawPath: string | undefined): OsFsPath {
  if (!rawPath) return cwd;
  const resolved = resolveToolPath(rawPath, cwd);
  if (!resolved) {
    throw new Error(`Invalid path: ${rawPath}`);
  }
  return resolved;
}

export const useGlobTool = defineSetup(() => {
  const { fs, cwdPath: cwd } = useDshSearchTarget();
  const spill = optionalInject(DshSpillService);
  inject(ToolCallService).useTool(
    dshTool({
      name: "glob",
    description: `Find files, not directories, whose paths match a glob pattern, including hidden and ignored files. Returns up to ${GLOB_MAX_RESULTS} paths in modification-time order; a larger result keeps the first paths and reports where the complete list was saved.`,
    parameters: globParameters,
    skipSpill: true,
    async execute(args, ctx) {
      const target = resolveSearchTarget(cwd, args.path);
      const result = await fs.glob(
        target,
        { pattern: args.pattern, hidden: true, includeIgnored: true },
        ctx.abortSignal,
      );
      const sorted = [...result.entries].sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));

      if (sorted.length === 0) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: "No files found" })],
        });
      }

      const allPaths = sorted.map((m) => m.relativePath);
      if (allPaths.length <= GLOB_MAX_RESULTS) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: allPaths.join("\n") })],
        });
      }

      const shown = allPaths.slice(0, GLOB_MAX_RESULTS);
      const ref = spill?.saveText("glob.txt", allPaths.join("\n"));
      const recovery = ref
        ? `Full sorted result stored at: ${ref.locator}. ${ref.retrievalHint}`
        : "The complete result could not be saved; narrow pattern or path to see more.";
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({
            text: `${shown.join("\n")}\n\n(Showing ${shown.length} of ${allPaths.length} paths. ${recovery})`,
          }),
        ],
      });
    },
  }));
});

export const useGrepTool = defineSetup(() => {
  const { fs, cwdPath: cwd } = useDshSearchTarget();
  const spill = optionalInject(DshSpillService);
  inject(ToolCallService).useTool(
    dshTool({
      name: "grep",
    description: `Search file contents with a ripgrep regular expression. Returns matching lines with line numbers, grouped by file. Returns up to ${GREP_MAX_MATCHES} matches; a larger result reports where the complete match list was saved.`,
    parameters: grepParameters,
    skipSpill: true,
    async execute(args, ctx) {
      const target = resolveSearchTarget(cwd, args.path);
      const result = await fs.grep(
        target,
        {
          pattern: args.pattern,
          ...(args.include ? { glob: args.include } : {}),
        },
        ctx.abortSignal,
      );

      const matches = result.matches.map((m) => {
        const rel = m.path.relativeTo(cwd);
        const displayPath = rel && rel.length > 0 ? rel : m.path.display;
        return {
          path: displayPath,
          lineNumber: m.lineNumber,
          line: m.isBinary ? m.text : truncateLineBytes(m.text, GREP_MAX_LINE_BYTES),
        };
      });

      if (matches.length === 0) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: "No matches found" })],
        });
      }

      const truncated = matches.length > GREP_MAX_MATCHES;
      const kept = truncated ? matches.slice(0, GREP_MAX_MATCHES) : matches;
      const header = truncated
        ? `Found ${kept.length} of ${matches.length} matches`
        : `Found ${matches.length} ${matches.length === 1 ? "match" : "matches"}`;
      const body = formatGrepMatches(kept);

      if (!truncated) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: `${header}\n\n${body}` })],
        });
      }

      const fullBody = formatGrepMatches(matches);
      const ref = spill?.saveText("grep.txt", `Found ${matches.length} matches\n\n${fullBody}`);
      const recovery = ref
        ? `Full grep result stored at: ${ref.locator}. ${ref.retrievalHint}`
        : "The complete result could not be saved; narrow pattern, path, or include to see more.";
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: `${header}\n\n${body}\n\n(${recovery})` })],
      });
    },
  }));
});

function formatGrepMatches(
  matches: readonly { path: string; lineNumber: number; line: string }[],
): string {
  const groups = new Map<string, { lineNumber: number; line: string }[]>();
  for (const m of matches) {
    let list = groups.get(m.path);
    if (!list) {
      list = [];
      groups.set(m.path, list);
    }
    list.push({ lineNumber: m.lineNumber, line: m.line });
  }
  const sections: string[] = [];
  for (const [path, list] of groups) {
    sections.push(`${path}\n${list.map((m) => `Line ${m.lineNumber}: ${m.line}`).join("\n")}`);
  }
  return sections.join("\n\n");
}

function truncateLineBytes(line: string, maxBytes: number): string {
  const buf = Buffer.from(line, "utf8");
  if (buf.length <= maxBytes) return line;
  let end = maxBytes;
  while (end > 0 && (buf.readUInt8(end) & 0xc0) === 0x80) end -= 1;
  return `${buf.subarray(0, end).toString("utf8")}...`;
}

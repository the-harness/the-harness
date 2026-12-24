import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { ExecutorTarget, useExecutorTargets } from "@harness/executor-manager";
import { FsService, OsFsPath, type FsExecutorId } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { TextBlock } from "@harness/llm";
import { StreamClientService } from "@harness/stream";
import { ToolCallService, functionTool } from "@harness/tool-call";
import { TransportClient } from "@harness/transport";
import { z } from "zod";
import { buildPiBashEnv } from "./bash.ts";
import type { piBash } from "./executor/index.ts";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  FIND_DEFAULT_LIMIT,
  GREP_DEFAULT_LIMIT,
  GREP_MAX_LINE_LENGTH,
  LS_DEFAULT_LIMIT,
} from "./truncate.ts";

export const readParameters = z.object({
  path: z.string().describe("Path to the file to read (relative or absolute)"),
  offset: z.number().optional().describe("Line number to start reading from (1-indexed)"),
  limit: z.number().optional().describe("Maximum number of lines to read"),
});

export const writeParameters = z.object({
  path: z.string().describe("Path to the file to write (relative or absolute)"),
  content: z.string().describe("Content to write to the file"),
});

function isSingleEditInput(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const edit = value as Record<string, unknown>;
  return typeof edit.oldText === "string" && typeof edit.newText === "string";
}

function prepareEditArguments(args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return args;
  }
  const input = { ...(args as Record<string, unknown>) };
  if (typeof input.edits === "string") {
    try {
      const parsed: unknown = JSON.parse(input.edits);
      if (Array.isArray(parsed) || isSingleEditInput(parsed)) {
        input.edits = parsed;
      }
    } catch {
      // let zod validation report the error
    }
  }
  if (isSingleEditInput(input.edits)) {
    input.edits = [input.edits];
  }
  if (typeof input.oldText === "string" && typeof input.newText === "string") {
    input.edits = [
      ...(Array.isArray(input.edits) ? input.edits : []),
      { oldText: input.oldText, newText: input.newText },
    ];
    delete input.oldText;
    delete input.newText;
  }
  return input;
}

export const editParameters = z.preprocess(
  prepareEditArguments,
  z.object({
    path: z.string().describe("Path to the file to edit (relative or absolute)"),
    edits: z
      .array(
        z.object({
          oldText: z
            .string()
            .min(1)
            .describe(
              "Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.",
            ),
          newText: z.string().describe("Replacement text for this targeted edit."),
        }),
      )
      .min(1)
      .describe(
        "One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits.",
      ),
  }),
);

export const bashParameters = z.object({
  command: z.string().describe("Bash command to execute"),
  timeout: z
    .number()
    .positive()
    .optional()
    .describe("Timeout in seconds (optional, no default timeout)"),
});

export const grepParameters = z.object({
  pattern: z.string().describe("Search pattern (regex or literal string)"),
  path: z.string().optional().describe("Directory or file to search (default: current directory)"),
  glob: z
    .string()
    .optional()
    .describe("Filter files by glob pattern, e.g. '*.ts' or '**/*.spec.ts'"),
  ignoreCase: z.boolean().optional().describe("Case-insensitive search (default: false)"),
  literal: z
    .boolean()
    .optional()
    .describe("Treat pattern as literal string instead of regex (default: false)"),
  context: z
    .number()
    .optional()
    .describe("Number of lines to show before and after each match (default: 0)"),
  limit: z.number().optional().describe("Maximum number of matches to return (default: 100)"),
});

export const findParameters = z.object({
  pattern: z
    .string()
    .describe("Glob pattern to match files, e.g. '*.ts', '**/*.json', or 'src/**/*.spec.ts'"),
  path: z.string().optional().describe("Directory to search in (default: current directory)"),
  limit: z.number().optional().describe("Maximum number of results (default: 1000)"),
});

export const lsParameters = z.object({
  path: z.string().optional().describe("Directory to list (default: current directory)"),
  limit: z.number().optional().describe("Maximum number of entries to return (default: 500)"),
});

const PI_EXECUTOR_PACKAGE = { id: "@harness/pi-tools/executor", revision: "v1" } as const;

function usePiTarget() {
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

export const useReadTool = defineSetup(() => {
  const { fs, cwdPath } = usePiTarget();
  inject(ToolCallService).useTool(
    functionTool({
      name: "read",
      description: `Read the contents of a file. Supports text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments. For text files, output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Use offset/limit for large text files. When you need the full file, continue with offset until complete.`,
      parameters: readParameters,
      async execute(input, { abortSignal }) {
        const { executeRead } = await import("./read.ts");
        return executeRead(fs, cwdPath, input, abortSignal);
      },
    }),
  );
});

export const useWriteTool = defineSetup(() => {
  const { fs, cwdPath } = usePiTarget();
  inject(ToolCallService).useTool(
    functionTool({
      name: "write",
      description:
        "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
      parameters: writeParameters,
      async execute(input, { abortSignal }) {
        const { executeWrite } = await import("./write.ts");
        return executeWrite(fs, cwdPath, input, abortSignal);
      },
    }),
  );
});

export const useEditTool = defineSetup(() => {
  const { fs, cwdPath } = usePiTarget();
  inject(ToolCallService).useTool(
    functionTool({
      name: "edit",
      description:
        "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
      parameters: editParameters,
      async execute(input, { abortSignal }) {
        const { executeEdit } = await import("./edit.ts");
        return executeEdit(fs, cwdPath, input, abortSignal);
      },
    }),
  );
});

export const useBashTool = defineSetup((sessionId?: string) => {
  const env = buildPiBashEnv(sessionId ?? optionalInject(Context)?.id ?? "default");
  const remote = optionalInject(TransportClient)
    ? inject(StreamClientService).use<typeof piBash>("pi-bash")
    : undefined;
  const cwd = remote ? undefined : inject(CwdService);
  inject(ToolCallService).useTool(
    functionTool({
      name: "bash",
      description: `Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.`,
      parameters: bashParameters,
      async execute({ command, timeout }, { abortSignal, reportOutput }) {
        if (remote) {
          let outputText = "(no output)";
          for await (const event of remote.exec({ command, timeout, env }, abortSignal)) {
            if (event.type === "data") reportOutput?.(event.text);
            else outputText = event.text;
          }
          return [TextBlock.create({ text: outputText })];
        }
        const { executeBash } = await import("./executor/bash.ts");
        return executeBash(cwd!.cwd, { command, timeout, env }, { abortSignal, reportOutput });
      },
    }),
  );
});

export const usePiExecutorTargets = defineSetup((setup: () => void) => {
  useExecutorTargets(PI_EXECUTOR_PACKAGE, setup);
});

export const usePiExecutorTools = defineSetup(() => {
  usePiExecutorTargets(() => {
    useReadTool();
    useBashTool();
    useEditTool();
    useWriteTool();
    useGrepTool();
    useFindTool();
    useLsTool();
  });
});

export const useGrepTool = defineSetup(() => {
  const { fs, cwdPath } = usePiTarget();
  inject(ToolCallService).useTool(
    functionTool({
      name: "grep",
      description: `Search file contents for a pattern. Returns matching lines with file paths and line numbers. Respects .gitignore. Output is truncated to ${GREP_DEFAULT_LIMIT} matches or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Long lines are truncated to ${GREP_MAX_LINE_LENGTH} chars.`,
      parameters: grepParameters,
      async execute(input, { abortSignal }) {
        const { executeGrep } = await import("./grep.ts");
        return executeGrep(fs, cwdPath, input, abortSignal);
      },
    }),
  );
});

export const useFindTool = defineSetup(() => {
  const { fs, cwdPath } = usePiTarget();
  inject(ToolCallService).useTool(
    functionTool({
      name: "find",
      description: `Search for files by glob pattern. Returns matching file paths relative to the search directory. Respects .gitignore. Output is truncated to ${FIND_DEFAULT_LIMIT} results or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first).`,
      parameters: findParameters,
      async execute(input, { abortSignal }) {
        const { executeFind } = await import("./find.ts");
        return executeFind(fs, cwdPath, input, abortSignal);
      },
    }),
  );
});

export const useLsTool = defineSetup(() => {
  const { fs, cwdPath } = usePiTarget();
  inject(ToolCallService).useTool(
    functionTool({
      name: "ls",
      description: `List directory contents. Returns entries sorted alphabetically, with '/' suffix for directories. Includes dotfiles. Output is truncated to ${LS_DEFAULT_LIMIT} entries or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first).`,
      parameters: lsParameters,
      async execute(input, { abortSignal }) {
        const { executeLs } = await import("./ls.ts");
        return executeLs(fs, cwdPath, input, abortSignal);
      },
    }),
  );
});

import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { ToolCallService, functionTool } from "@harness/tool-call";
import { TransportClient } from "@harness/transport";
import { z } from "zod";
import { buildPiBashEnv } from "./bash.ts";
import type { piBash, piFs } from "./executor/index.ts";
import { createFindTool } from "./find.ts";
import { createGrepTool } from "./grep.ts";
import { createLsTool } from "./ls.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES } from "./truncate.ts";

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

function usePiFs() {
  const fs = optionalInject(TransportClient)
    ? inject(RpcClientService).use<typeof piFs>("pi-fs")
    : undefined;
  return { fs, cwd: fs ? undefined : inject(CwdService) };
}

export const useReadTool = defineSetup(() => {
  const { fs, cwd } = usePiFs();
  inject(ToolCallService).useTool(
    functionTool({
      name: "read",
      description: `Read the contents of a file. Supports text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments. For text files, output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Use offset/limit for large text files. When you need the full file, continue with offset until complete.`,
      parameters: readParameters,
      async execute(input, { abortSignal }) {
        if (fs) return fs.read(input, abortSignal);
        const { executeRead } = await import("./executor/read.ts");
        return executeRead(cwd!, input, abortSignal);
      },
    }),
  );
});

export const useWriteTool = defineSetup(() => {
  const { fs, cwd } = usePiFs();
  inject(ToolCallService).useTool(
    functionTool({
      name: "write",
      description:
        "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
      parameters: writeParameters,
      async execute(input, { abortSignal }) {
        if (fs) return fs.write(input, abortSignal);
        const { executeWrite } = await import("./executor/write.ts");
        return executeWrite(cwd!, input, abortSignal);
      },
    }),
  );
});

export const useEditTool = defineSetup(() => {
  const { fs, cwd } = usePiFs();
  inject(ToolCallService).useTool(
    functionTool({
      name: "edit",
      description:
        "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
      parameters: editParameters,
      async execute(input, { abortSignal }) {
        if (fs) return fs.edit(input, abortSignal);
        const { executeEdit } = await import("./executor/edit.ts");
        return executeEdit(cwd!, input, abortSignal);
      },
    }),
  );
});

export const useBashTool = defineSetup((sessionId?: string) => {
  const resolvedId = sessionId ?? optionalInject(Context)?.id ?? "default";
  const env = buildPiBashEnv(resolvedId);
  const bash = optionalInject(TransportClient)
    ? inject(StreamClientService).use<typeof piBash>("pi-bash")
    : undefined;
  const cwd = bash ? undefined : inject(CwdService);
  inject(ToolCallService).useTool(
    functionTool({
      name: "bash",
      description: `Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.`,
      parameters: bashParameters,
      async execute({ command, timeout }, { abortSignal, reportOutput }) {
        if (bash) {
          let outputText = "(no output)";
          for await (const event of bash.exec({ command, timeout, env }, abortSignal)) {
            if (event.type === "data") {
              reportOutput?.(event.text);
            } else {
              outputText = event.text;
            }
          }
          return [TextBlock.create({ text: outputText })];
        }
        const { executeBash } = await import("./executor/bash.ts");
        return executeBash(cwd!.cwd, { command, timeout, env }, { abortSignal, reportOutput });
      },
    }),
  );
});

export const useGrepTool = defineSetup(() => {
  inject(ToolCallService).useTool(createGrepTool(inject(CwdService)));
});

export const useFindTool = defineSetup(() => {
  inject(ToolCallService).useTool(createFindTool(inject(CwdService)));
});

export const useLsTool = defineSetup(() => {
  inject(ToolCallService).useTool(createLsTool(inject(CwdService)));
});

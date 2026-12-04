// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { appendFile, mkdir, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { inject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { isSensitiveFile, useToolPathResolver } from "./path.ts";
import { kimiTool } from "./tool.ts";

const WRITE_DESCRIPTION = [
  "Create, append to, or replace a file entirely.",
  "",
  "- Use Write only for new files, complete replacements, or content with little continuity.",
  "- Do not create unsolicited documentation files (`*.md` write-ups, `README`s, summaries) just because a task finished — write one only when the user asks for it, or when a task or project instruction requires it (e.g. the plan-mode plan file, created with Write when plan mode directs you to, or a changeset the repo mandates).",
  "- Read before overwriting an existing file.",
  "- Write ignores the Read/Edit line-number view. NEVER include line prefixes.",
  "- Write outputs content literally, including supplied line endings: \\n stays LF, \\r\\n stays CRLF.",
  "- For new content too large for one call, overwrite the first chunk, then append subsequent chunks. Never chunk Write to modify an existing file.",
  "",
].join("\n");

const APPLIED_NOTE =
  "<system>The change is applied; there is no need to Read the file back to check it.</system>";

export const writeParameters = z.object({
  path: z
    .string()
    .describe(
      "Path to the file to create, append to, or completely overwrite. Relative paths resolve against the working directory; a path outside the working directory must be absolute. Missing parent directories are created automatically.",
    ),
  content: z
    .string()
    .describe(
      "Raw full file content to write exactly as provided. This does not use the Read/Edit text view.",
    ),
  mode: z
    .enum(["overwrite", "append"])
    .optional()
    .describe(
      "Write mode. Defaults to overwrite. append adds content to the end exactly as provided and does not add a newline.",
    ),
});

function errnoCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function ensureParentDirectory(parent: string): Promise<string | undefined> {
  try {
    const info = await stat(parent);
    return info.isDirectory() ? undefined : `Parent path is not a directory: ${parent}.`;
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") return undefined;
  }
  try {
    await mkdir(parent, { recursive: true });
    return undefined;
  } catch (mkdirError) {
    return errorText(mkdirError);
  }
}

export function useWriteTool(): void {
  const resolvePath = useToolPathResolver();
  inject(ToolCallService).useTool(kimiTool({
    name: "Write",
    description: WRITE_DESCRIPTION,
    parameters: writeParameters,
    async execute(args) {
      const target = resolvePath(args.path, "write");
      if (isSensitiveFile(target)) {
        throw new Error(
          `"${args.path}" matches a sensitive-file pattern (env / credential / SSH key). Access is blocked to protect secrets.`,
        );
      }
      const mode = args.mode ?? "overwrite";
      const write = () =>
        mode === "append"
          ? appendFile(target, args.content, "utf8")
          : writeFile(target, args.content, "utf8");
      try {
        try {
          await write();
        } catch (error) {
          const code = errnoCode(error);
          if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
          const parentError = await ensureParentDirectory(dirname(target));
          if (parentError !== undefined) throw new Error(parentError);
          await write();
        }
      } catch (error) {
        if (errnoCode(error) === "ENOENT") {
          throw new Error(`Failed to write ${args.path}: parent directory does not exist.`);
        }
        throw new Error(errorText(error));
      }
      const bytesWritten = Buffer.byteLength(args.content, "utf8");
      const verb = mode === "append" ? "Appended" : "Wrote";
      return [
        TextBlock.create({
          text: `${verb} ${String(bytesWritten)} bytes to ${args.path}\n${APPLIED_NOTE}`,
        }),
      ];
    },
  }));
}

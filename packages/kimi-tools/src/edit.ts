// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { defineSetup, inject } from "@harness/di";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { isSensitiveFile, useKimiFsTarget } from "./path.ts";
import { kimiTool } from "./tool.ts";

const EDIT_DESCRIPTION = [
  "Perform exact replacements in existing files.",
  "",
  "- Drop the line-number prefix and tab; match only file content.",
  "- `old_string` must be unique unless `replace_all` is set.",
  "- If `old_string` is ambiguous, add surrounding context.",
  "",
].join("\n");

const APPLIED_NOTE =
  "<system>The change is applied; there is no need to Read the file back to check it.</system>";

export const editParameters = z.object({
  path: z
    .string()
    .describe(
      "Path to the text file to edit. Relative paths resolve against the working directory; a path outside the working directory must be absolute.",
    ),
  old_string: z
    .string()
    .min(1)
    .describe(
      "Exact content to replace from the Read output view, without the line-number prefix. Use LF for pure CRLF files; use actual \\r escapes where Read shows \\r.",
    ),
  new_string: z
    .string()
    .describe(
      "Replacement text in the same Read output view. LF is written back as CRLF only for pure CRLF files.",
    ),
  replace_all: z
    .boolean()
    .optional()
    .describe("Set true only when every occurrence of old_string should be replaced."),
});

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPureCrLf(text: string): boolean {
  return text.includes("\r\n") && !/[\r\n]/.test(text.replaceAll("\r\n", ""));
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let position = 0;
  while (position < text.length) {
    const index = text.indexOf(needle, position);
    if (index === -1) break;
    count += 1;
    position = index + needle.length;
  }
  return count;
}

function notFoundMessage(path: string): string {
  return `old_string not found in ${path}, the file contents may be out of date. Please use the Read Tool to reload the content.\n`;
}

function notUniqueMessage(path: string, count: number): string {
  return `old_string is not unique in ${path} (found ${String(count)} occurrences). To replace every occurrence, set replace_all=true. To replace only one occurrence, include more surrounding context in old_string.`;
}

export const useEditTool = defineSetup(() => {
  const { fs, resolvePath } = useKimiFsTarget();
  inject(ToolCallService).useTool(
    kimiTool({
      name: "Edit",
    description: EDIT_DESCRIPTION,
    parameters: editParameters,
    async execute(args, ctx) {
      const abortSignal = ctx.abortSignal;
      const target = resolvePath(args.path, "write");
      if (isSensitiveFile(target.path)) {
        throw new Error(
          `"${args.path}" matches a sensitive-file pattern (env / credential / SSH key). Access is blocked to protect secrets.`,
        );
      }
      if (args.old_string === args.new_string) {
        throw new Error("No changes to make: old_string and new_string are exactly the same.");
      }
      try {
        const info = await fs.stat(target, abortSignal);
        if (info.type === "directory") throw new Error(`${args.path} is not a file.`);
        const readResult = await fs.read(target, undefined, abortSignal);
        const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          readResult.bytes,
        );
        const crlf = isPureCrLf(raw);
        const text = crlf ? raw.replaceAll("\r\n", "\n") : raw;
        let updated: string;
        let count: number;
        if (args.replace_all === true) {
          const parts = text.split(args.old_string);
          count = parts.length - 1;
          if (count === 0) throw new Error(notFoundMessage(args.path));
          updated = parts.join(args.new_string);
        } else {
          count = countOccurrences(text, args.old_string);
          if (count === 0) throw new Error(notFoundMessage(args.path));
          if (count > 1) throw new Error(notUniqueMessage(args.path, count));
          const index = text.indexOf(args.old_string);
          updated =
            text.slice(0, index) + args.new_string + text.slice(index + args.old_string.length);
        }
        const content = crlf ? updated.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n") : updated;
        await fs.write(
          target,
          Buffer.from(content, "utf8"),
          {
            overwrite: true,
            ...(readResult.version !== undefined ? { expectedVersion: readResult.version } : {}),
          },
          abortSignal,
        );
        const word = count === 1 ? "occurrence" : "occurrences";
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: `Replaced ${String(count)} ${word} in ${args.path}\n${APPLIED_NOTE}`,
            }),
          ],
        });
      } catch (error) {
        throw new Error(errorText(error));
      }
    },
  }));
});

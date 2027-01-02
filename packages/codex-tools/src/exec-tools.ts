// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

import { TextBlock, ToolResultMessage } from "@harness/llm";
import { ZodToolDefinition } from "@harness/tool-call";
import type { ExecSessionStore } from "./executor/exec.ts";
import {
  applyPatchParameters,
  type ApplyPatchArgs,
  execCommandParameters,
  writeStdinParameters,
} from "./parameters.ts";

const EXEC_COMMAND_DESCRIPTION =
  "Runs a command in a PTY, returning output or a session ID for ongoing interaction.";
const WRITE_STDIN_DESCRIPTION =
  "Writes characters to an existing unified exec session and returns recent output.";
const APPLY_PATCH_DESCRIPTION =
  "The `apply_patch` tool can be used to edit files. Provide the complete patch text in the `patch` parameter.";

export type ExecClient = Pick<ExecSessionStore, "execCommand" | "writeStdin">;

export function createExecCommandTool(store: ExecClient) {
  return ZodToolDefinition.create({
    name: "exec_command",
    description: EXEC_COMMAND_DESCRIPTION,
    parameters: execCommandParameters,
    execute: async (args, ctx) =>
      ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({
            text: await store.execCommand(args, {
              signal: ctx.abortSignal,
              steerSignal: ctx.acceptRelease(),
              reportOutput: ctx.reportOutput,
            }),
          }),
        ],
      }),
  });
}

export function createWriteStdinTool(store: ExecClient) {
  return ZodToolDefinition.create({
    name: "write_stdin",
    description: WRITE_STDIN_DESCRIPTION,
    parameters: writeStdinParameters,
    execute: async (args, ctx) =>
      ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({
            text: await store.writeStdin(args, {
              signal: ctx.abortSignal,
              steerSignal: ctx.acceptRelease(),
              reportOutput: ctx.reportOutput,
            }),
          }),
        ],
      }),
  });
}

export function createApplyPatchTool(
  apply: (input: ApplyPatchArgs, signal: AbortSignal) => Promise<string>,
) {
  return ZodToolDefinition.create({
    name: "apply_patch",
    description: APPLY_PATCH_DESCRIPTION,
    parameters: applyPatchParameters,
    execute: async (input, ctx) =>
      ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: await apply(input, ctx.abortSignal) })],
      }),
  });
}

// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

import { TextBlock } from "@harness/llm";
import { functionTool } from "@harness/tool-call";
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
  return functionTool({
    name: "exec_command",
    description: EXEC_COMMAND_DESCRIPTION,
    parameters: execCommandParameters,
    execute: async (args, { abortSignal: signal, acceptRelease, reportOutput }) => [
      TextBlock.create({
        text: await store.execCommand(args, {
          signal,
          steerSignal: acceptRelease(),
          reportOutput,
        }),
      }),
    ],
  });
}

export function createWriteStdinTool(store: ExecClient) {
  return functionTool({
    name: "write_stdin",
    description: WRITE_STDIN_DESCRIPTION,
    parameters: writeStdinParameters,
    execute: async (args, { abortSignal: signal, acceptRelease, reportOutput }) => [
      TextBlock.create({
        text: await store.writeStdin(args, {
          signal,
          steerSignal: acceptRelease(),
          reportOutput,
        }),
      }),
    ],
  });
}

export function createApplyPatchTool(
  apply: (input: ApplyPatchArgs, signal: AbortSignal) => Promise<string>,
) {
  return functionTool({
    name: "apply_patch",
    description: APPLY_PATCH_DESCRIPTION,
    parameters: applyPatchParameters,
    execute: async (input, { abortSignal }) => [
      TextBlock.create({ text: await apply(input, abortSignal) }),
    ],
  });
}

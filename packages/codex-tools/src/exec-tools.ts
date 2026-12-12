// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

import {
  ApplyPatchError,
  type CodexApplyPatchService,
  type VerifiedPatch,
} from "@harness/codex-apply-patch";
import type { CwdService } from "@harness/cwd";
import type { JobService } from "@harness/jobs";
import { TextBlock } from "@harness/llm";
import { functionTool } from "@harness/tool-call";
import { ExecSessionStore } from "./exec.ts";
import type { CodexToolsOptions } from "./index.ts";
import {
  applyPatchParameters,
  execCommandParameters,
  writeStdinParameters,
} from "./parameters.ts";

const EXEC_COMMAND_DESCRIPTION =
  "Runs a command in a PTY, returning output or a session ID for ongoing interaction.";
const WRITE_STDIN_DESCRIPTION =
  "Writes characters to an existing unified exec session and returns recent output.";
const APPLY_PATCH_DESCRIPTION =
  "The `apply_patch` tool can be used to edit files. Provide the complete patch text in the `patch` parameter.";

const stores = new WeakMap<JobService, ExecSessionStore>();

export function getOrCreateExecSessionStore(
  jobService: JobService,
  cwdService: CwdService,
  applyPatch: CodexApplyPatchService,
  options: CodexToolsOptions = {},
): ExecSessionStore {
  let store = stores.get(jobService);
  if (!store) {
    store = new ExecSessionStore(jobService, cwdService, applyPatch, {
      maxOutputTokens: options.maxOutputTokens,
      backgroundTerminalMaxTimeoutMs: options.backgroundTerminalMaxTimeoutMs,
    });
    stores.set(jobService, store);
  }
  return store;
}

export function createExecCommandTool(store: ExecSessionStore) {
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

export function createWriteStdinTool(store: ExecSessionStore) {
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

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createApplyPatchTool(applyPatch: CodexApplyPatchService) {
  return functionTool({
    name: "apply_patch",
    description: APPLY_PATCH_DESCRIPTION,
    parameters: applyPatchParameters,
    execute({ patch }) {
      let verified: VerifiedPatch;
      try {
        verified = applyPatch.verify(patch);
      } catch (error) {
        if (error instanceof ApplyPatchError) {
          throw new Error(`apply_patch verification failed: ${error.message}`);
        }
        throw error;
      }
      const start = performance.now();
      try {
        const summary = applyPatch.formatSummary(applyPatch.apply(verified));
        const wallTime = ((performance.now() - start) / 1000).toFixed(1);
        return [
          TextBlock.create({
            text: `Exit code: 0\nWall time: ${wallTime} seconds\nOutput:\n${summary}`,
          }),
        ];
      } catch (error) {
        const wallTime = ((performance.now() - start) / 1000).toFixed(1);
        throw new Error(
          `Exit code: 1\nWall time: ${wallTime} seconds\nOutput:\n${formatError(error)}\n`,
        );
      }
    },
  });
}

// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

export {
  createRequestUserInputAsyncTool,
  createRequestUserInputTool,
  shouldEnableRequestUserInput,
  type RequestUserInputOptions,
} from "./request-user-input.ts";

export {
  clampExecYieldTime,
  clampWriteStdinYieldTime,
  DEFAULT_BACKGROUND_TERMINAL_MAX_TIMEOUT_MS,
  DEFAULT_EXEC_YIELD_TIME_MS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  ExecJob,
  ExecSessionStore,
  MAX_CAPTURED_OUTPUT_BYTES,
  MAX_EXEC_PROCESSES,
  MAX_MODEL_OUTPUT_BYTES,
  MAX_YIELD_TIME_MS,
  MIN_EMPTY_YIELD_TIME_MS,
  MIN_YIELD_TIME_MS,
  PROTECTED_EXEC_SESSIONS,
  type ExecCollectOptions,
  type ExecJobOptions,
  type ExecRequestContext,
  type ExecSessionStoreOptions,
} from "./executor/exec.ts";
export {
  applyPatchParameters,
  execCommandParameters,
  updatePlanParameters,
  viewImageParameters,
  webSearchParameters,
  writeStdinParameters,
  type ApplyPatchArgs,
  type ExecCommandArgs,
  type UpdatePlanArgs,
  type ViewImageArgs,
  type WebSearchArgs,
  type WriteStdinArgs,
} from "./parameters.ts";

export { CodexWorkspaceTools } from "./workspace.ts";

export interface CodexToolsOptions {
  readonly updatePlan?: boolean; // default: false
  readonly viewImage?: boolean; // default: true
  readonly webSearch?: boolean; // default: true
  readonly maxOutputTokens?: number; // default: 10000
  readonly backgroundTerminalMaxTimeoutMs?: number; // default: 300000
  readonly registerApplyPatchTool?: boolean; // default: false
}

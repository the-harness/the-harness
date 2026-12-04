// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Readable } from "node:stream";
import { CwdService } from "@harness/cwd";
import { inject, useServices } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import {
  generateTaskId,
  KimiTaskRegistry,
  type KimiTask,
  type KimiTaskStatus,
} from "./task.ts";
import { kimiTool, renderPrompt } from "./tool.ts";

export const DEFAULT_TIMEOUT_S = 60;
export const MAX_TIMEOUT_S = 5 * 60;
export const DEFAULT_BACKGROUND_TIMEOUT_S = 10 * 60;
export const MAX_BACKGROUND_TIMEOUT_S = 24 * 60 * 60;

const MS_PER_SECOND = 1000;
const OUTPUT_LIMIT_BYTES = 16 * 1024 * 1024;
const KILL_GRACE_MS = 5000;
const STREAM_DRAIN_GRACE_MS = 250;
const BASH_CANDIDATES = ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"];

const SHELL_PATH = resolveShellPath();
const SHELL_NAME =
  process.platform === "win32" || basename(SHELL_PATH) === "bash" ? "bash" : "sh";

const TIMEOUT_MOVES_TO_BACKGROUND =
  "Set `timeout` for possibly long-running commands. A foreground command that hits its timeout is moved to the background instead of being killed, and you are notified when it completes. The user can also move a running foreground command to the background at any time.";

const BACKGROUND_GUIDANCE =
  "For long-running builds, tests, watchers, or servers that the conversation should not wait on, set `run_in_background=true` with a short `description`; the call returns a task ID. Set `disable_timeout=true` only when the task should run without a timeout. You are notified automatically when the task completes, so return control to the user instead of waiting on it. Use `TaskOutput` only for a non-blocking snapshot, and `TaskStop` only to cancel.";

const OUTPUT_LIMIT_REASON =
  "Output limit exceeded: the command produced more than 16 MiB and was " +
  "terminated. Redirect large output to a file (e.g. `command > out.txt`) and " +
  "inspect it in slices instead.";

const BASH_DESCRIPTION_TEMPLATE = [
  "Execute a `${SHELL_NAME}` command. Use this for shell semantics — pipes, env, processes, git, package managers, build/test runners, anything genuinely interactive or multi-step.",
  "",
  "**Translate these to a dedicated tool instead:**",
  "- `cat` / `head` / `tail` (known path) → `Read`",
  "- `echo > file` / `cat <<EOF` → `Write`",
  "- `find` / recursive `ls` to locate files by name pattern → `Glob` (plain `ls <known-directory>` is fine for listing a directory)",
  "- `grep` / `rg` (search file contents) → `Grep`",
  "- `echo` / `printf` (talk to the user) → just output text directly",
  "",
  "Each call runs in a fresh shell: variables and `cd` do not persist, so pass `cwd` or use absolute paths. stdout and stderr are combined and may be truncated; a non-zero exit ends the output with `Command failed with exit code: N`. Do not run interactive commands or commands that never exit. ${TIMEOUT_GUIDANCE}",
  "",
  "${BACKGROUND_GUIDANCE}",
  "",
  "- Use `&&` for commands that depend on each other. Issue independent read-only commands (separate `git show`, `ls`, or status checks) as parallel Bash calls in one response instead of chaining them or stitching their output with `echo` separators.",
  "- Avoid `..` paths outside the working directory, and do not modify files outside it unless explicitly instructed.",
  "- Do not use superuser privileges unless explicitly instructed. Run git-mutating commands such as `git commit`, `git push`, `git reset`, and `git rebase` only when the user asks for them.",
  "- Command availability depends on the host; run `which <command>` before relying on an uncommon one. For GitHub work (PRs, issues, CI runs, API queries), prefer the `gh` CLI when installed.",
  "",
].join("\n");

export const bashParameters = z.object({
  command: z.string().min(1).describe("The command to execute."),
  cwd: z
    .string()
    .optional()
    .describe(
      "The working directory in which to run the command. When omitted, the command runs in the session's working directory.",
    ),
  timeout: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      `Optional timeout in seconds for the command to execute. Foreground default ${String(DEFAULT_TIMEOUT_S)}s, max ${String(MAX_TIMEOUT_S)}s. Background default ${String(DEFAULT_BACKGROUND_TIMEOUT_S)}s, max ${String(MAX_BACKGROUND_TIMEOUT_S)}s. Ignored for background commands when disable_timeout=true.`,
    ),
  description: z
    .string()
    .optional()
    .describe(
      "A short description for the background task. Required when run_in_background is true.",
    ),
  run_in_background: z
    .boolean()
    .optional()
    .describe("Whether to run the command as a background task."),
  disable_timeout: z
    .boolean()
    .optional()
    .describe(
      "If true, do not apply a timeout to the command. Only applies when run_in_background is true.",
    ),
});

interface BashResult {
  readonly text: string;
  readonly isError: boolean;
}

interface BashCompletion {
  readonly status: KimiTaskStatus;
  readonly exitCode: number | null;
  readonly stopReason?: string;
  readonly interrupted: boolean;
  readonly timeoutMs: number;
}

function timeoutCapS(isBackground: boolean): number {
  return isBackground ? MAX_BACKGROUND_TIMEOUT_S : MAX_TIMEOUT_S;
}

function normalizeTimeoutMs(timeout: number | undefined, isBackground: boolean): number {
  const defaultSeconds = isBackground ? DEFAULT_BACKGROUND_TIMEOUT_S : DEFAULT_TIMEOUT_S;
  const value = timeout ?? defaultSeconds;
  return Math.min(value, timeoutCapS(isBackground)) * MS_PER_SECOND;
}

function formatTimeoutLabel(timeoutMs: number): string {
  return timeoutMs % MS_PER_SECOND === 0
    ? `${String(timeoutMs / MS_PER_SECOND)}s`
    : `${String(timeoutMs)}ms`;
}

function resolveShellPath(): string {
  if (process.platform === "win32") return "bash";
  for (const candidate of BASH_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return "/bin/sh";
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

const WINDOWS_NUL_REDIRECT = /(\d?&?>+\s*)[Nn][Uu][Ll](?=\s|$|[|&;)\n])/g;

function rewriteWindowsNullRedirect(command: string): string {
  return command.replace(WINDOWS_NUL_REDIRECT, "$1/dev/null");
}

function foregroundDescription(command: string, description: string | undefined): string {
  if (description !== undefined && description.length > 0) return description;
  const preview = command.length > 60 ? `${command.slice(0, 60)}…` : command;
  return `Bash: ${preview}`;
}

function joinOutput(output: string, message: string): string {
  if (output.length === 0) return message;
  return output.endsWith("\n") ? `${output}${message}` : `${output}\n${message}`;
}

function nextStepLines(scenario: "background_started" | "foreground_detached"): string {
  if (scenario === "foreground_detached") {
    return (
      "next_step: The task now runs in the background. You will be automatically notified " +
      "when it completes — do NOT wait, poll, or call TaskOutput on it; continue with your current work.\n"
    );
  }
  return (
    "next_step: The completion arrives automatically in a later turn — do NOT wait, poll, " +
    "or call TaskOutput on it; continue with your current work.\n" +
    "next_step: Use TaskStop only if the task must be cancelled.\n"
  );
}

function backgroundStartedText(
  task: KimiTask,
  description: string,
  scenario: "background_started" | "foreground_detached",
  foregroundOutput: string,
): string {
  const metadata =
    `task_id: ${task.taskId}\n` +
    `pid: ${String(task.pid)}\n` +
    `description: ${description}\n` +
    "status: running\n" +
    "automatic_notification: true\n" +
    nextStepLines(scenario) +
    "human_shell_hint: The task is visible in the background-task panel.";
  return foregroundOutput.length === 0
    ? metadata
    : `${metadata}\n\nforeground_output:\n${foregroundOutput}`;
}

function completionResult(task: KimiTask, current: BashCompletion): BashResult {
  const output = task.text();
  if (current.status === "timed_out") {
    return {
      text: joinOutput(output, `Command killed by timeout (${formatTimeoutLabel(current.timeoutMs)})`),
      isError: true,
    };
  }
  if (current.status === "killed" && current.interrupted) {
    return { text: joinOutput(output, "Interrupted by user"), isError: true };
  }
  if (
    (current.status === "failed" || current.status === "killed") &&
    current.stopReason !== undefined
  ) {
    return { text: joinOutput(output, current.stopReason), isError: true };
  }
  if (current.exitCode === 0) {
    return {
      text: output.length === 0 ? "Command executed successfully." : output,
      isError: false,
    };
  }
  const buffer =
    output.length === 0 ? `Process exited with code ${String(current.exitCode)}` : output;
  return {
    text: joinOutput(buffer, `Command failed with exit code: ${String(current.exitCode)}.`),
    isError: true,
  };
}

function spawnShell(command: string, cwd: string): ChildProcess {
  return spawn(SHELL_PATH, ["-c", `cd ${shellQuote(cwd)} && ${command}`], {
    cwd,
    env: {
      ...process.env,
      NO_COLOR: "1",
      TERM: "dumb",
      GIT_TERMINAL_PROMPT: process.env["GIT_TERMINAL_PROMPT"] ?? "0",
      SHELL: SHELL_PATH,
    },
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
}

function waitForSpawn(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once("spawn", () => {
      resolve();
    });
    child.once("error", (error) => {
      reject(error);
    });
  });
}

function signalProcess(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    try {
      child.kill(signal);
    } catch {}
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {}
  }
}

function observeStream(stream: Readable, onText: (text: string) => void): Promise<void> {
  stream.setEncoding("utf8");
  stream.on("data", onText);
  return new Promise((resolve) => {
    const done = (): void => {
      stream.off("data", onText);
      stream.off("end", done);
      stream.off("close", done);
      stream.off("error", done);
      resolve();
    };
    stream.once("end", done);
    stream.once("close", done);
    stream.once("error", done);
  });
}

async function waitForStreamDrain(drained: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      drained,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STREAM_DRAIN_GRACE_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function useBashTool(): void {
  const cwdService = inject(CwdService);
  useServices([KimiTaskRegistry]);
  const tasks = inject(KimiTaskRegistry);

  inject(ToolCallService).useTool(
    kimiTool({
      name: "Bash",
      description: renderPrompt(BASH_DESCRIPTION_TEMPLATE, {
        SHELL_NAME,
        TIMEOUT_GUIDANCE: TIMEOUT_MOVES_TO_BACKGROUND,
        BACKGROUND_GUIDANCE,
      }),
      parameters: bashParameters,
      async execute(args, ctx) {
        const startsInBackground = args.run_in_background === true;
        if (ctx.abortSignal.aborted) throw new Error("Aborted before command started");
        if (args.command.length === 0) throw new Error("Command cannot be empty.");
        const trimmedDescription = args.description?.trim();
        if (
          startsInBackground &&
          (trimmedDescription === undefined || trimmedDescription.length === 0)
        ) {
          throw new Error("description is required when run_in_background is true.");
        }

        const cwd = resolve(cwdService.cwd, args.cwd ?? "");
        const command =
          process.platform === "win32" ? rewriteWindowsNullRedirect(args.command) : args.command;
        const description = startsInBackground
          ? (trimmedDescription as string)
          : foregroundDescription(args.command, trimmedDescription);
        const foregroundTimeoutMs = normalizeTimeoutMs(args.timeout, false);
        const timeoutMs = startsInBackground
          ? args.disable_timeout === true
            ? undefined
            : args.timeout === undefined
              ? DEFAULT_BACKGROUND_TIMEOUT_S * MS_PER_SECOND
              : normalizeTimeoutMs(args.timeout, true)
          : foregroundTimeoutMs;

        const child = spawnShell(command, cwd);
        await waitForSpawn(child);
        child.stdin?.end();

        let timedOut = false;
        let interrupted = false;
        let stoppedByTask = false;
        let stopReason: string | undefined;
        let detached = startsInBackground;
        let outputBytes = 0;
        let outputLimitTripped = false;
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        let forceHandle: ReturnType<typeof setTimeout> | undefined;

        let settleResult: ((value: BashResult) => void) | undefined;
        const result = new Promise<BashResult>((resolve) => {
          settleResult = resolve;
        });
        const settle = (value: BashResult): void => {
          const resolve = settleResult;
          settleResult = undefined;
          resolve?.(value);
        };

        const requestStop = (): void => {
          signalProcess(child, "SIGTERM");
          forceHandle ??= setTimeout(() => {
            signalProcess(child, "SIGKILL");
          }, KILL_GRACE_MS);
        };

        const task = tasks.register({
          taskId: generateTaskId("Bash"),
          description,
          command,
          pid: child.pid ?? 0,
          detached: startsInBackground,
          timeoutMs,
          parentToolCallId: ctx.callId,
          terminate: (reason) => {
            stoppedByTask = true;
            stopReason = reason;
            requestStop();
          },
        });

        const onOutput = (text: string): void => {
          outputBytes += Buffer.byteLength(text, "utf8");
          if (!outputLimitTripped && outputBytes > OUTPUT_LIMIT_BYTES) {
            outputLimitTripped = true;
            stopReason = OUTPUT_LIMIT_REASON;
            signalProcess(child, "SIGTERM");
          }
          task.append(text);
          ctx.reportOutput?.(text);
        };

        let releaseSignal: AbortSignal | undefined;
        const detachToBackground = (): void => {
          if (detached) return;
          detached = true;
          task.detach();
          settle({
            text: backgroundStartedText(task, description, "foreground_detached", task.text()),
            isError: false,
          });
          ctx.abortSignal.removeEventListener("abort", onAbort);
          releaseSignal?.removeEventListener("abort", onSteer);
          armTimeout(DEFAULT_BACKGROUND_TIMEOUT_S * MS_PER_SECOND);
        };

        const armTimeout = (duration: number | undefined): void => {
          if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
          timeoutHandle = undefined;
          if (duration === undefined || duration <= 0) return;
          timeoutHandle = setTimeout(() => {
            timeoutHandle = undefined;
            if (!detached) {
              detachToBackground();
              return;
            }
            timedOut = true;
            stopReason = "Timed out";
            requestStop();
          }, duration);
        };

        const onAbort = (): void => {
          interrupted = true;
          stopReason = "Aborted by the user";
          requestStop();
        };
        const onSteer = (): void => {
          if (timeoutHandle !== undefined) {
            clearTimeout(timeoutHandle);
            timeoutHandle = undefined;
          }
          detachToBackground();
        };
        // Background tasks outlive the turn that started them.
        if (!startsInBackground) {
          if (ctx.abortSignal.aborted) onAbort();
          else ctx.abortSignal.addEventListener("abort", onAbort, { once: true });
          releaseSignal = ctx.acceptRelease();
          if (releaseSignal.aborted) onSteer();
          else releaseSignal.addEventListener("abort", onSteer, { once: true });
        }

        const drained = Promise.all([
          observeStream(child.stdout as Readable, onOutput),
          observeStream(child.stderr as Readable, onOutput),
        ]).then(() => undefined);
        void drained.catch(() => {});

        const exitCode = new Promise<number | null>((resolve) => {
          child.once("exit", (code) => {
            resolve(code);
          });
        });

        void (async () => {
          const code = await exitCode;
          if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
          if (forceHandle !== undefined) clearTimeout(forceHandle);
          ctx.abortSignal.removeEventListener("abort", onAbort);
          releaseSignal?.removeEventListener("abort", onSteer);
          await waitForStreamDrain(drained);
          const status: KimiTaskStatus = timedOut
            ? "timed_out"
            : interrupted || stoppedByTask
              ? "killed"
              : code === 0
                ? "completed"
                : "failed";
          const completion = detached
            ? undefined
            : completionResult(task, {
                status,
                exitCode: code,
                stopReason,
                interrupted,
                timeoutMs: foregroundTimeoutMs,
              });
          task.finish({ status, exitCode: code, stopReason });
          if (completion !== undefined) settle(completion);
        })();

        armTimeout(timeoutMs);
        if (startsInBackground) {
          settle({
            text: backgroundStartedText(task, description, "background_started", ""),
            isError: false,
          });
        }

        const final = await result;
        if (final.isError) throw new Error(final.text);
        return [TextBlock.create({ text: final.text })];
      },
    }),
  );
}

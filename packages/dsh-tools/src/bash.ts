import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { DshJobsService } from "@harness/dsh-jobs";
import { DshSpillService } from "@harness/dsh-spill";
import { dshTool } from "@harness/dsh-tool";

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_STREAM_CHARS = 50_000;

export const bashParameters = z.object({
  description: z
    .string()
    .describe(
      'Clear, concise description of what this command does in active voice, 5-10 words (shown in the UI). Examples: "ls" → "List files in current directory"; "git status" → "Show working tree status"; "npm install" → "Install package dependencies".',
    ),
  command: z.string().describe("The bash command to execute."),
  timeoutMs: z
    .number()
    .optional()
    .describe(
      "Timeout in milliseconds. The executor applies its configured default and cap, and kills the command on expiry.",
    ),
  workdir: z
    .string()
    .optional()
    .describe("Working directory for this command. Defaults to the session workspace; a relative path is resolved against it."),
  run_in_background: z
    .boolean()
    .optional()
    .describe("Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies."),
});

const BASH_DESCRIPTION = [
  "Execute a bash command (`bash -c`) and return its stdout/stderr. Each call runs in a fresh shell; pass `workdir` instead of using `cd`. Managed `$DSH_*` variables expose current harness environment facts. Long output is truncated to its tail; the full output is saved to a file whose path is reported when available. Provide `description` before `command` in the arguments. Before any delete or move, verify that the resolved absolute target path is the intended one; never run it against a computed path you have not checked. An unset variable expands to an empty string, so guard variables in such paths with `${VAR:?}`. Commands may run under a file sandbox; a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]`, a policy denial: do not retry another way.",
].join("\n");

export function useBashTool(): void {
  const toolCall = inject(ToolCallService);
  const cwdService = inject(CwdService);
  const jobs = optionalInject(DshJobsService);
  const spill = optionalInject(DshSpillService);

  toolCall.useTool(
    dshTool({
      name: "bash",
      description: BASH_DESCRIPTION,
      parameters: bashParameters,
      skipSpill: true,
      async execute(args, { abortSignal: signal, acceptRelease, reportOutput }) {
        const workdir = args.workdir ? resolve(cwdService.cwd, args.workdir) : cwdService.cwd;
        const env: Record<string, string | undefined> = {
          ...process.env,
          DSH_WORKSPACE: cwdService.cwd,
        };

        if (args.run_in_background && jobs !== undefined) {
          const jobId = jobs.startJob({
            kind: "bash",
            label: args.description,
            run: ({ signal: jobSignal, appendStdout, appendStderr, setKill }) =>
              new Promise((resolveJob) => {
                const child = spawn("bash", ["-c", args.command], {
                  cwd: workdir,
                  env,
                  stdio: ["ignore", "pipe", "pipe"],
                });
                setKill(() => {
                  try {
                    child.kill("SIGTERM");
                  } catch {
                    // ignore
                  }
                });
                const onAbort = () => {
                  try {
                    child.kill("SIGTERM");
                  } catch {
                    // ignore
                  }
                };
                jobSignal.addEventListener("abort", onAbort, { once: true });

                child.stdout?.on("data", (chunk: Buffer) => {
                  appendStdout(chunk.toString("utf8"));
                });
                child.stderr?.on("data", (chunk: Buffer) => {
                  appendStderr(chunk.toString("utf8"));
                });
                child.on("error", (err) => {
                  jobSignal.removeEventListener("abort", onAbort);
                  resolveJob({ status: "failed", detail: err.message });
                });
                child.on("close", (code, sig) => {
                  jobSignal.removeEventListener("abort", onAbort);
                  if (jobSignal.aborted) {
                    resolveJob({ status: "killed" });
                  } else if (sig !== null) {
                    resolveJob({ status: "killed", detail: `signal ${sig}` });
                  } else if (code !== 0) {
                    resolveJob({ status: "failed", detail: `exit code ${code}` });
                  } else {
                    resolveJob({ status: "completed", detail: "exit code 0" });
                  }
                });
              }),
          });
          return [TextBlock.create({ text: `started background job ${jobId}` })];
        }

        const timeoutMs = Math.min(
          MAX_TIMEOUT_MS,
          Math.max(100, args.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        );

        const result = await new Promise<{
          readonly stdout: string;
          readonly stderr: string;
          readonly exitCode: number | null;
          readonly signal: string | null;
          readonly timedOut: boolean;
          readonly backgroundJobId?: string;
        }>((resolveExec, rejectExec) => {
          const child = spawn("bash", ["-c", args.command], {
            cwd: workdir,
            env,
            stdio: ["ignore", "pipe", "pipe"],
          });
          let stdout = "";
          let stderr = "";
          let timedOut = false;
          let closed = false;
          let detached = false;
          let onStdoutChunk = (text: string) => {
            stdout += text;
            reportOutput?.(text);
          };
          let onStderrChunk = (text: string) => {
            stderr += text;
            reportOutput?.(text);
          };
          let onChildError = (err: Error) => {
            clearTimeout(timer);
            cleanupForeground();
            rejectExec(err);
          };
          let onChildClose = (exitCode: number | null, sig: string | null) => {
            clearTimeout(timer);
            cleanupForeground();
            resolveExec({ stdout, stderr, exitCode, signal: sig, timedOut });
          };

          const timer = setTimeout(() => {
            timedOut = true;
            try {
              child.kill("SIGTERM");
            } catch {
              // ignore
            }
          }, timeoutMs);

          const onAbort = () => {
            try {
              child.kill("SIGTERM");
            } catch {
              // ignore
            }
          };
          const onSteer = () => {
            if (closed || detached || jobs === undefined) return;
            detached = true;
            clearTimeout(timer);
            cleanupForeground();
            const jobId = jobs.startJob({
              kind: "bash",
              label: args.description,
              run: ({ signal: jobSignal, appendStdout, appendStderr, setKill }) =>
                new Promise((resolveJob) => {
                  setKill(() => {
                    try {
                      child.kill("SIGTERM");
                    } catch {
                      // ignore
                    }
                  });
                  const onJobAbort = () => {
                    try {
                      child.kill("SIGTERM");
                    } catch {
                      // ignore
                    }
                  };
                  jobSignal.addEventListener("abort", onJobAbort, { once: true });
                  onStdoutChunk = (text) => appendStdout(text);
                  onStderrChunk = (text) => appendStderr(text);
                  onChildError = (err) => {
                    jobSignal.removeEventListener("abort", onJobAbort);
                    resolveJob({ status: "failed", detail: err.message });
                  };
                  onChildClose = (code, sig) => {
                    jobSignal.removeEventListener("abort", onJobAbort);
                    if (jobSignal.aborted) {
                      resolveJob({ status: "killed" });
                    } else if (sig !== null) {
                      resolveJob({ status: "killed", detail: `signal ${sig}` });
                    } else if (code !== 0) {
                      resolveJob({ status: "failed", detail: `exit code ${code}` });
                    } else {
                      resolveJob({ status: "completed", detail: "exit code 0" });
                    }
                  };
                }),
            });
            resolveExec({
              stdout,
              stderr,
              exitCode: null,
              signal: null,
              timedOut: false,
              backgroundJobId: jobId,
            });
          };
          const cleanupForeground = () => {
            signal.removeEventListener("abort", onAbort);
            steerSignal?.removeEventListener("abort", onSteer);
          };
          signal.addEventListener("abort", onAbort, { once: true });
          const steerSignal = jobs !== undefined ? acceptRelease() : undefined;
          if (steerSignal !== undefined) {
            if (steerSignal.aborted) onSteer();
            else steerSignal.addEventListener("abort", onSteer, { once: true });
          }

          child.stdout?.on("data", (chunk: Buffer) => {
            onStdoutChunk(chunk.toString("utf8"));
          });
          child.stderr?.on("data", (chunk: Buffer) => {
            onStderrChunk(chunk.toString("utf8"));
          });
          child.on("error", (err) => {
            closed = true;
            onChildError(err);
          });
          child.on("close", (exitCode, sig) => {
            closed = true;
            onChildClose(exitCode, sig);
          });
        });

        const outText = formatStream(result.stdout, "bash-stdout", spill);
        const errText = formatStream(result.stderr, "bash-stderr", spill);
        let body = "";
        if (outText.length > 0) body += outText;
        if (errText.length > 0) {
          if (body.length > 0 && !body.endsWith("\n")) body += "\n";
          body += `[stderr]\n${errText}`;
        }
        if (body.length === 0) body = "(no output)";

        const markers: string[] = [];
        if (result.backgroundJobId !== undefined) {
          markers.push(
            `[moved to background job ${result.backgroundJobId} due to user steer; collect with job_output, stop with job_kill]`,
          );
        } else if (result.timedOut) {
          markers.push(`[timed out after ${timeoutMs}ms]`);
        } else if (result.signal !== null) {
          markers.push(`[killed by signal: ${result.signal}]`);
        } else if (result.exitCode !== null && result.exitCode !== 0) {
          markers.push(`[exit code: ${result.exitCode}]`);
        }

        const text = markers.length > 0 ? `${body}\n${markers.join("\n")}` : body;
        return [TextBlock.create({ text })];
      },
    }),
  );
}

function formatStream(
  raw: string,
  name: string,
  spill: DshSpillService | undefined,
): string {
  if (raw.length <= MAX_STREAM_CHARS) return raw;
  const tail = raw.slice(raw.length - MAX_STREAM_CHARS);
  const spillPath = spill?.saveText(`${name}.txt`, raw).locator;
  return `${tail}\n[output truncated; full output: ${spillPath ?? "(unavailable)"}]`;
}

import { ChatSession } from "@harness/chat-session";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import { Job, JobService, type JobContext } from "@harness/jobs";
import { TextBlock, UserMessage } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { onScopeDispose } from "reactivity";
import { z } from "zod";
import { DshSpillService } from "@harness/dsh-spill";
import { dshTool } from "@harness/dsh-tool";

export type DshJobStatus = "running" | "completed" | "failed" | "killed" | "timed_out";

export interface DshJobSnapshot {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly status: DshJobStatus;
  readonly detail?: string;
}

interface TrackedJob {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly job: Job;
  stdout: string;
  stderr: string;
  readStdoutPos: number;
  readStderrPos: number;
  status: DshJobStatus;
  detail?: string;
  spillPath?: string;
  readonly done: Promise<void>;
  killFn?: () => void;
}

class RunnerJob extends Job<void> {
  private readonly fn: (signal: AbortSignal) => Promise<void>;

  constructor(fn: (signal: AbortSignal) => Promise<void>) {
    super();
    this.fn = fn;
  }

  protected run(ctx: JobContext<void>): Promise<void> {
    return this.fn(ctx.abortSignal);
  }
}
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const MAX_WAIT_TIMEOUT_MS = 300_000;
const MAX_JOB_OUTPUT_BYTES = 50 * 1024;
const INLINE_NOTICE_BYTES = 8 * 1024;

export class DshJobsService {
  private readonly jobs = inject(JobService);
  private readonly chat = optionalInject(ChatSession);
  private readonly context = inject(Context);
  private readonly spill = optionalInject(DshSpillService);
  private readonly tracked = new Map<string, TrackedJob>();
  private counter = 0;

  constructor() {
    onScopeDispose(() => {
      for (const entry of this.tracked.values()) {
        if (entry.status === "running") {
          entry.killFn?.();
        }
      }
      this.tracked.clear();
    });
  }

  startJob(options: {
    readonly kind: string;
    readonly label: string;
    readonly run: (hooks: {
      readonly signal: AbortSignal;
      readonly appendStdout: (text: string) => void;
      readonly appendStderr: (text: string) => void;
      readonly setKill: (kill: () => void) => void;
    }) => Promise<{ readonly status: DshJobStatus; readonly detail?: string }>;
  }): string {
    this.counter += 1;
    const id = `job-${this.counter}`;
    let resolveDone!: () => void;
    const done = new Promise<void>((res) => {
      resolveDone = res;
    });

    const entry: TrackedJob = {
      id,
      kind: options.kind,
      label: options.label,
      job: undefined as unknown as Job,
      stdout: "",
      stderr: "",
      readStdoutPos: 0,
      readStderrPos: 0,
      status: "running",
      done,
    };

    const job = this.jobs.spawn(
      new RunnerJob(async (signal) => {
        try {
          const outcome = await options.run({
            signal,
            appendStdout: (text) => {
              entry.stdout += text;
            },
            appendStderr: (text) => {
              entry.stderr += text;
            },
            setKill: (kill) => {
              entry.killFn = kill;
            },
          });
          if (entry.status === "running") {
            entry.status = outcome.status;
            entry.detail = outcome.detail;
          }
        } catch (error) {
          if (entry.status === "running") {
            entry.status = signal.aborted ? "killed" : "failed";
            entry.detail = error instanceof Error ? error.message : String(error);
          }
        } finally {
          if (this.spill !== undefined && (entry.stdout.length > 0 || entry.stderr.length > 0)) {
            const combined = entry.stderr.length > 0
              ? `${entry.stdout}${entry.stdout.endsWith("\n") || entry.stdout.length === 0 ? "" : "\n"}[stderr]\n${entry.stderr}`
              : entry.stdout;
            if (Buffer.byteLength(combined, "utf8") > MAX_JOB_OUTPUT_BYTES) {
              entry.spillPath = this.spill.saveText(`${id}.log`, combined).locator;
            }
          }
          resolveDone();
          this.emitCompletionNotice(entry);
        }
      }),
    );

    (entry as { job: Job }).job = job;
    this.tracked.set(id, entry);
    return id;
  }

  list(): readonly DshJobSnapshot[] {
    return [...this.tracked.values()].map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      label: entry.label,
      status: entry.status,
      detail: entry.detail,
    }));
  }

  async readOutput(
    jobId: string,
    options: {
      readonly wait?: boolean;
      readonly timeoutMs?: number;
      readonly steerSignal?: AbortSignal;
    } = {},
  ): Promise<{ readonly text: string; readonly job: DshJobSnapshot }> {
    const entry = this.tracked.get(jobId);
    if (!entry) throw new Error(`Unknown job "${jobId}"`);

    if (options.wait && entry.status === "running" && !options.steerSignal?.aborted) {
      const timeout = Math.min(
        MAX_WAIT_TIMEOUT_MS,
        Math.max(100, options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
      );
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          cleanup();
          resolve();
        }, timeout);
        const onSteer = () => {
          cleanup();
          resolve();
        };
        const cleanup = () => {
          clearTimeout(timer);
          options.steerSignal?.removeEventListener("abort", onSteer);
        };
        options.steerSignal?.addEventListener("abort", onSteer, { once: true });
        void entry.done.then(() => {
          cleanup();
          resolve();
        });
      });
    }

    const outDelta = entry.stdout.slice(entry.readStdoutPos);
    const errDelta = entry.stderr.slice(entry.readStderrPos);
    entry.readStdoutPos = entry.stdout.length;
    entry.readStderrPos = entry.stderr.length;

    let body = "";
    if (outDelta.length > 0) body += outDelta;
    if (errDelta.length > 0) {
      if (body.length > 0 && !body.endsWith("\n")) body += "\n";
      body += `[stderr]\n${errDelta}`;
    }
    if (body.length === 0) body = "(no new output)";

    if (Buffer.byteLength(body, "utf8") > MAX_JOB_OUTPUT_BYTES) {
      body = `${tailUtf8(body, MAX_JOB_OUTPUT_BYTES)}\n[output truncated]`;
    }

    const snap: DshJobSnapshot = {
      id: entry.id,
      kind: entry.kind,
      label: entry.label,
      status: entry.status,
      detail: entry.detail,
    };
    const separator = body.endsWith("\n") ? "" : "\n";
    return {
      text: `${body}${separator}${statusLine(snap)}`,
      job: snap,
    };
  }

  kill(
    jobId: string,
    reason?: string,
  ): { readonly outcome: "already-finished" | "cancellation-requested"; readonly job: DshJobSnapshot } {
    const entry = this.tracked.get(jobId);
    if (!entry) throw new Error(`Unknown job "${jobId}"`);

    if (entry.status !== "running") {
      return {
        outcome: "already-finished",
        job: {
          id: entry.id,
          kind: entry.kind,
          label: entry.label,
          status: entry.status,
          detail: entry.detail,
        },
      };
    }

    entry.status = "killed";
    entry.detail = reason;
    entry.killFn?.();
    entry.job.abort();

    return {
      outcome: "cancellation-requested",
      job: {
        id: entry.id,
        kind: entry.kind,
        label: entry.label,
        status: entry.status,
        detail: entry.detail,
      },
    };
  }

  private emitCompletionNotice(entry: TrackedJob): void {
    const outDelta = entry.stdout.slice(entry.readStdoutPos);
    const errDelta = entry.stderr.slice(entry.readStderrPos);
    const snap: DshJobSnapshot = {
      id: entry.id,
      kind: entry.kind,
      label: entry.label,
      status: entry.status,
      detail: entry.detail,
    };
    const noticeDetail = ` (${entry.kind}: ${entry.label}) finished ${statusLine(snap)}`;
    let output = outDelta;
    if (errDelta.length > 0) {
      if (output.length > 0 && !output.endsWith("\n")) output += "\n";
      output += `[stderr]\n${errDelta}`;
    }

    let text: string;
    if (output.length === 0) {
      text = `background job ${entry.id}${noticeDetail}. No new output.`;
    } else if (Buffer.byteLength(output, "utf8") <= INLINE_NOTICE_BYTES) {
      entry.readStdoutPos = entry.stdout.length;
      entry.readStderrPos = entry.stderr.length;
      text = `background job ${entry.id}${noticeDetail}. Output:\n${output.replace(/\n$/, "")}`;
    } else {
      text = `background job ${entry.id}${noticeDetail}. Read its output with job_output.`;
    }

    const message = UserMessage.create({ content: [TextBlock.create({ text })] });
    if (this.chat) {
      this.chat.append(message);
    } else {
      this.context.pending.push(message);
    }
  }
}

function statusLine(snapshot: DshJobSnapshot): string {
  return snapshot.detail !== undefined
    ? `[status: ${snapshot.status}, ${snapshot.detail}]`
    : `[status: ${snapshot.status}]`;
}

function tailUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf.readUInt8(start) & 0xc0) === 0x80) {
    start += 1;
  }
  return buf.subarray(start).toString("utf8");
}

export const jobOutputParameters = z.object({
  job_id: z.string().min(1).describe("Job id returned by the tool that started the background work."),
  wait: z
    .boolean()
    .optional()
    .describe(
      "Block until the job finishes or the timeout expires; a timed-out wait leaves the job running. Defaults to false.",
    ),
  timeout_ms: z
    .number()
    .optional()
    .describe("Max wait in milliseconds with wait: true. Defaults to and is capped by configuration."),
});

export const jobListParameters = z.object({});

export const jobKillParameters = z.object({
  job_id: z.string().min(1).describe("Job id returned by the tool that started the background work."),
  reason: z.string().optional().describe("Optional short reason, recorded in the log and forwarded to the job."),
});

export function useJobTools(): void {
  const toolCall = inject(ToolCallService);
  const jobs = inject(DshJobsService);

  toolCall.useTool(
    dshTool({
      name: "job_output",
      description:
        "Read a background job: output since the previous read for stream jobs, or the result of a finished final-output job.",
      parameters: jobOutputParameters,
      async execute(args, { acceptRelease }) {
        const result = await jobs.readOutput(args.job_id, {
          wait: args.wait,
          timeoutMs: args.timeout_ms,
          steerSignal: args.wait ? acceptRelease() : undefined,
        });
        return [TextBlock.create({ text: result.text })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
      name: "job_list",
      description: "List your background jobs (running and finished) with their ids, kinds, and statuses.",
      parameters: jobListParameters,
      execute() {
        const list = jobs.list();
        const text =
          list.length === 0
            ? "(no background jobs)"
            : list.map((t) => `${t.id} [${t.kind}] ${t.status} — ${t.label}`).join("\n");
        return [TextBlock.create({ text })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
      name: "job_kill",
      description: "Request cancellation of a running background job.",
      parameters: jobKillParameters,
      execute(args) {
        const result = jobs.kill(args.job_id, args.reason);
        const text =
          result.outcome === "already-finished"
            ? `job ${result.job.id} had already finished ${statusLine(result.job)}`
            : `requested cancellation of job ${result.job.id}`;
        return [TextBlock.create({ text })];
      },
    }),
  );
}

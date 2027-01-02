// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { join } from "node:path";
import { brand, type Branded } from "@harness/brand";
import { Context } from "@harness/context";
import { optionalInject } from "@harness/di";
import { TextBlock, ToolResultMessage, UserMessage, type ToolCallId } from "@harness/llm";
import { onScopeDispose } from "reactivity";
import { z } from "zod";
import { resolveKimiDataDir } from "./dataDir.ts";
import { sliceOnCodePointBoundary } from "./text.ts";
import { kimiTool } from "./tool.ts";

export type KimiTaskStatus = "running" | "completed" | "failed" | "timed_out" | "killed" | "lost";

type KimiSubagentId = Branded<"KimiSubagentId">;

const TERMINAL_STATUSES: ReadonlySet<KimiTaskStatus> = new Set<KimiTaskStatus>([
  "completed",
  "failed",
  "timed_out",
  "killed",
  "lost",
]);

const TASK_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const RETAINED_OUTPUT_CHARS = 10_000_000;
const OUTPUT_PREVIEW_BYTES = 32 * 1024;
const PAGING_HINT_LINES = 300;
const DEFAULT_LIST_LIMIT = 20;
const MS_PER_SECOND = 1000;
const WAIT_FOR_MAX_TIMEOUT_S = 90;

const TASK_LIST_DESCRIPTION = [
  "List background tasks and their current status, including task IDs for `TaskOutput`.",
  "",
  "After context compaction, or whenever unsure which tasks are running, call TaskList instead of guessing IDs. With `active_only=false`, `lost` tasks from previous processes may appear; treat them as terminated.",
  "",
  "This tool is read-only and safe in plan mode; it does not return task output.",
  "",
].join("\n");

const TASK_OUTPUT_DESCRIPTION = [
  "Retrieve a non-blocking snapshot of a running or completed background task.",
  "",
  "Use after `Bash(run_in_background=true)`, `Agent(run_in_background=true)`, or `AskUserQuestion(background=true)` to check progress or read completed output. Prefer automatic completion notifications over polling. If your next step depends on task completion, run the task in the foreground instead.",
  "",
].join("\n");

const TASK_STOP_DESCRIPTION = [
  "Stop a running background task.",
  "",
  "Only use this when a task must genuinely be cancelled — for a task that is",
  "finishing normally, wait for its completion notification or inspect it with",
  "`TaskOutput` instead of stopping it.",
  "",
  "Guidelines:",
  "- This is a general-purpose stop capability for any background task. It is not",
  "  a bash-specific kill.",
  "- Stopping a task is destructive: it may leave partial side effects behind.",
  "  Use it with care.",
  "- If the task has already finished, this tool simply returns its current",
  "  status.",
  "",
].join("\n");

const WAIT_FOR_DESCRIPTION = [
  "Wait for background tasks to finish without ending the current turn.",
  "",
  "Only call this tool when you really have no other work to do and your next step cannot proceed without the result of a running background task (a sub-agent, a background bash command, or a background AskUserQuestion). The call suspends inside the current turn until the task finishes or the timeout elapses, then returns the outcome so you can keep working in the same turn. While waiting, no LLM requests are made, but the user is kept waiting too.",
  "",
  "When background tasks finish, they notify you automatically, so you do not need to busily wait for them.",
  "",
  "Guidelines:",
  "",
  "- Before calling WaitFor, think about what else you can do meanwhile: another part of the task, verifying earlier work, or ending your turn with a progress update. If there is anything, do that instead.",
  "- Do not call WaitFor right after dispatching work whose result you do not need yet.",
  "- After a timeout, prefer moving on to other work over calling WaitFor again; repeated waits keep the user waiting.",
  "- Without `task_id`, tasks started during the wait are not covered by it; their completion arrives via the usual automatic notification.",
  "- With `task_id`, the wait ends when that task finishes. An unknown `task_id` is an error; a task that has already finished returns immediately.",
  "- When no background tasks are running, WaitFor returns immediately without waiting.",
  "- Waiting has no side effects on the waited tasks: WaitFor never stops a task, and interrupting the wait (for example, a new user message) leaves every task running.",
  "- WaitFor returns only the wait outcome. Use TaskOutput to read task output; completion notifications still arrive automatically.",
  "- You can only wait for background tasks started by this agent; task IDs belonging to other agents are unknown here.",
  "",
].join("\n");

export const taskListParameters = z.object({
  active_only: z.boolean().optional().describe("Whether to list only non-terminal background tasks."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum number of tasks to return."),
});

export const taskOutputParameters = z.object({
  task_id: z.string().describe("The background task ID to inspect."),
});

export const taskStopParameters = z.object({
  task_id: z.string().describe("The background task ID to stop."),
  reason: z.string().optional().describe("Short reason recorded when the task is stopped."),
});

export const waitForParameters = z.object({
  timeout: z
    .number()
    .int()
    .positive()
    .max(WAIT_FOR_MAX_TIMEOUT_S)
    .describe(
      `Maximum time to wait, in seconds (1-${String(WAIT_FOR_MAX_TIMEOUT_S)}). Pick it from how long you expect the task to take, not the maximum. A timeout is not an error: the tool returns the tasks that are still running.`,
    ),
  task_id: z
    .string()
    .optional()
    .describe(
      "The background task ID to wait for. When omitted, the wait ends as soon as any background task that was running at call time finishes.",
    ),
});

export type KimiTaskKind = "process" | "agent";

export interface KimiTaskTiming {
  readonly startedAt: number;
  readonly endedAt: number | null;
}

export interface KimiTaskBaseInfo extends KimiTaskTiming {
  readonly taskId: string;
  readonly description: string;
  readonly status: KimiTaskStatus;
  readonly detached: boolean;
  readonly stopReason?: string;
  readonly timeoutMs?: number;
  readonly kind: KimiTaskKind;
  readonly parentToolCallId?: ToolCallId;
}

export interface KimiTaskProcessInfo extends KimiTaskBaseInfo {
  readonly kind: "process";
  readonly command: string;
  readonly pid: number;
  readonly exitCode: number | null;
}

export interface KimiTaskAgentInfo extends KimiTaskBaseInfo {
  readonly kind: "agent";
  readonly agentId: KimiSubagentId;
  readonly profileName: string;
  readonly model?: string;
}

export type KimiTaskInfo = KimiTaskProcessInfo | KimiTaskAgentInfo;

export interface KimiTaskOutputSnapshot {
  readonly outputPath?: string;
  readonly outputSizeBytes: number;
  readonly previewBytes: number;
  readonly truncated: boolean;
  readonly fullOutputAvailable: boolean;
  readonly preview: string;
}

export interface KimiTaskRegistrationBase {
  readonly taskId: string;
  readonly description: string;
  readonly detached: boolean;
  readonly timeoutMs?: number;
  readonly parentToolCallId?: ToolCallId;
  readonly logDir?: string;
  readonly terminate: (reason: string) => void;
}

export interface KimiTaskProcessRegistration extends KimiTaskRegistrationBase {
  readonly kind?: "process";
  readonly command: string;
  readonly pid: number;
}

export interface KimiTaskAgentRegistration extends KimiTaskRegistrationBase {
  readonly kind: "agent";
  readonly agentId: KimiSubagentId;
  readonly profileName: string;
  readonly model?: string;
}

export type KimiTaskRegistration = KimiTaskProcessRegistration | KimiTaskAgentRegistration;

export interface KimiTaskFinish {
  readonly status: KimiTaskStatus;
  readonly exitCode?: number | null;
  readonly stopReason?: string;
  readonly suppressNotification?: boolean;
}

function isTerminalTaskStatus(status: KimiTaskStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

/** Matches Kimi Code: `<tool-slug>-<8 lowercase alphanumerics>`. */
export function generateTaskId(toolName: string): string {
  const slug =
    toolName
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-+|-+$/g, "") || "task";
  let suffix = "";
  for (const byte of randomBytes(8)) suffix += TASK_ID_ALPHABET[byte % TASK_ID_ALPHABET.length];
  return `${slug}-${suffix}`;
}

export class KimiTask {
  readonly taskId: string;
  readonly kind: KimiTaskKind;
  readonly description: string;
  readonly command: string;
  readonly pid: number;
  readonly agentId?: KimiSubagentId;
  readonly profileName?: string;
  readonly model?: string;
  readonly startedAt: number;
  readonly timeoutMs?: number;
  readonly parentToolCallId?: ToolCallId;
  readonly done: Promise<KimiTaskInfo>;

  status: KimiTaskStatus = "running";
  endedAt: number | null = null;
  exitCode: number | null = null;
  stopReason?: string;
  notificationSuppressed = false;

  private readonly terminate: (reason: string) => void;
  private readonly finishListeners: Array<(task: KimiTask) => void> = [];
  private readonly chunks: string[] = [];
  private retainedChars = 0;
  private totalBytes = 0;
  private detachedValue: boolean;
  private logStream: WriteStream | undefined;
  private logPathValue: string | undefined;
  private resolveDone: (info: KimiTaskInfo) => void = () => {};

  constructor(options: KimiTaskRegistration) {
    this.taskId = options.taskId;
    this.kind = options.kind ?? "process";
    this.description = options.description;
    if (options.kind === "agent") {
      this.command = "";
      this.pid = 0;
      this.agentId = options.agentId;
      this.profileName = options.profileName;
      this.model = options.model;
    } else {
      this.command = options.command;
      this.pid = options.pid;
    }
    this.startedAt = Date.now();
    this.timeoutMs = options.timeoutMs;
    this.parentToolCallId = options.parentToolCallId;
    this.detachedValue = options.detached;
    this.terminate = options.terminate;
    this.done = new Promise<KimiTaskInfo>((resolve) => {
      this.resolveDone = resolve;
    });
    this.logPathValue = this.openLog(options.logDir);
    this.logStream = this.openLogStream();
  }

  get detached(): boolean {
    return this.detachedValue;
  }

  get logPath(): string | undefined {
    return this.logPathValue;
  }

  detach(): void {
    this.detachedValue = true;
  }

  suppressNotification(): void {
    this.notificationSuppressed = true;
  }

  append(text: string): void {
    if (text.length === 0) return;
    this.totalBytes += Buffer.byteLength(text, "utf8");
    const remaining = RETAINED_OUTPUT_CHARS - this.retainedChars;
    if (remaining > 0) {
      const kept = text.length <= remaining ? text : sliceOnCodePointBoundary(text, remaining);
      this.chunks.push(kept);
      this.retainedChars += kept.length;
    }
    this.logStream?.write(text);
  }

  text(): string {
    return this.chunks.join("");
  }

  info(): KimiTaskInfo {
    const base: KimiTaskBaseInfo = {
      taskId: this.taskId,
      description: this.description,
      status: this.status,
      detached: this.detachedValue,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      stopReason: this.stopReason,
      timeoutMs: this.timeoutMs,
      kind: this.kind,
      parentToolCallId: this.parentToolCallId,
    };
    if (this.kind === "agent") {
      return {
        ...base,
        kind: "agent",
        agentId: this.agentId ?? brand<KimiSubagentId>(this.taskId),
        profileName: this.profileName ?? "coder",
        model: this.model,
      };
    }
    return {
      ...base,
      kind: "process",
      command: this.command,
      pid: this.pid,
      exitCode: this.exitCode,
    };
  }

  output(maxPreviewBytes: number): KimiTaskOutputSnapshot {
    const bytes = Buffer.from(this.text(), "utf8");
    const previewBytes = Math.min(Math.max(0, maxPreviewBytes), bytes.length);
    const preview = bytes.subarray(bytes.length - previewBytes).toString("utf8");
    return {
      outputPath: this.logPath,
      outputSizeBytes: this.totalBytes,
      previewBytes: Buffer.byteLength(preview, "utf8"),
      truncated: this.totalBytes > previewBytes,
      fullOutputAvailable: this.logPath !== undefined,
      preview,
    };
  }

  onFinish(listener: (task: KimiTask) => void): void {
    this.finishListeners.push(listener);
  }

  finish(options: KimiTaskFinish): void {
    if (isTerminalTaskStatus(this.status)) return;
    this.status = options.status;
    this.exitCode = options.exitCode ?? null;
    this.stopReason = options.stopReason;
    if (options.suppressNotification) this.notificationSuppressed = true;
    this.endedAt = Date.now();
    this.logStream?.end();
    this.resolveDone(this.info());
    for (const listener of this.finishListeners) listener(this);
  }

  stop(reason: string): Promise<KimiTaskInfo> {
    if (!isTerminalTaskStatus(this.status)) this.terminate(reason);
    return this.done;
  }

  private openLog(logDir?: string): string | undefined {
    const dir = logDir ?? resolveKimiDataDir("tasks");
    try {
      mkdirSync(dir, { recursive: true });
      return join(dir, `${this.taskId}.log`);
    } catch {
      return undefined;
    }
  }

  private openLogStream(): WriteStream | undefined {
    if (this.logPathValue === undefined) return undefined;
    try {
      const stream = createWriteStream(this.logPathValue);
      stream.on("error", () => {
        this.logStream = undefined;
        this.logPathValue = undefined;
      });
      return stream;
    } catch {
      return undefined;
    }
  }
}

export class KimiTaskRegistry {
  private readonly context = optionalInject(Context);
  private readonly tasks = new Map<string, KimiTask>();
  private readonly finishListeners: Array<(task: KimiTask) => void> = [];
  private readonly changeListeners: Array<() => void> = [];

  register(options: KimiTaskRegistration): KimiTask {
    const task = new KimiTask({
      ...options,
      logDir: options.logDir ?? resolveKimiDataDir("tasks", this.context?.id),
    });
    task.onFinish((finished) => {
      for (const listener of this.finishListeners) listener(finished);
      this.notifyChange();
    });
    this.tasks.set(task.taskId, task);
    this.notifyChange();
    return task;
  }

  onFinish(listener: (task: KimiTask) => void): () => void {
    this.finishListeners.push(listener);
    return () => {
      const index = this.finishListeners.indexOf(listener);
      if (index >= 0) this.finishListeners.splice(index, 1);
    };
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.push(listener);
    return () => {
      const index = this.changeListeners.indexOf(listener);
      if (index >= 0) this.changeListeners.splice(index, 1);
    };
  }

  notifyChange(): void {
    for (const listener of this.changeListeners) listener();
  }

  task(taskId: string): KimiTask | undefined {
    return this.tasks.get(taskId);
  }

  all(): readonly KimiTask[] {
    return [...this.tasks.values()];
  }

  running(): readonly KimiTask[] {
    return [...this.tasks.values()].filter((task) => task.status === "running");
  }

  list(activeOnly: boolean, limit?: number): readonly KimiTaskInfo[] {
    const listed: KimiTaskInfo[] = [];
    for (const task of this.tasks.values()) {
      if (isTerminalTaskStatus(task.status) && (activeOnly || !task.detached)) continue;
      listed.push(task.info());
      if (limit !== undefined && listed.length >= limit) break;
    }
    return listed;
  }

  async stopAll(reason: string): Promise<void> {
    const running = this.running();
    await Promise.all(running.map((task) => task.stop(reason)));
  }
}

function formatValue(value: unknown): string {
  return typeof value === "string" ? value : String(value);
}

function fieldName(key: string): string {
  return key.replaceAll(/[A-Z]/g, (match) => `_${match.toLowerCase()}`);
}

function formatPlainObject(record: object): string {
  return Object.entries(record)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${fieldName(key)}: ${formatValue(value)}`)
    .join("\n");
}

function withoutTiming(record: object): object {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key !== "startedAt" && key !== "endedAt") fields[key] = value;
  }
  return fields;
}

function formatTaskWallTime(timing: KimiTaskTiming): string {
  const durationMs = Math.max(0, (timing.endedAt ?? Date.now()) - timing.startedAt);
  return `${(durationMs / MS_PER_SECOND).toFixed(3)} seconds`;
}

export function formatTaskRecord<T extends KimiTaskTiming>(record: T): string {
  const body = formatPlainObject(withoutTiming(record));
  const wallTime = `Wall time: ${formatTaskWallTime(record)}`;
  return body.length === 0 ? wallTime : `${wallTime}\n${body}`;
}

function formatTaskList(tasks: readonly KimiTaskInfo[], activeOnly: boolean): string {
  const label = activeOnly ? "active_background_tasks" : "background_tasks";
  const header = `${label}: ${String(tasks.length)}`;
  if (tasks.length === 0) return `${header}\nNo background tasks found.`;
  return `${header}\n${tasks.map((task) => formatTaskRecord(task)).join("\n---\n")}`;
}

function terminalReason(
  info: KimiTaskInfo,
): "timed_out" | "stopped" | "failed" | undefined {
  if (info.status === "timed_out") return "timed_out";
  if (info.status === "killed" && info.stopReason !== undefined) return "stopped";
  if (info.status === "failed" && info.stopReason !== undefined) return "failed";
  return undefined;
}

function fullOutputHint(output: KimiTaskOutputSnapshot): string | undefined {
  if (!output.fullOutputAvailable || output.outputPath === undefined) return undefined;
  if (output.truncated) {
    return (
      `Only the last ${String(OUTPUT_PREVIEW_BYTES)} bytes are shown above. ` +
      "Use the Read tool with the output_path to page through the full log " +
      `(parameters: path, line_offset, n_lines; read about ${String(PAGING_HINT_LINES)} ` +
      "lines per page)."
    );
  }
  return (
    "The preview above is the complete output. Use the Read tool with the output_path " +
    "if you need to re-read the full log later " +
    `(parameters: path, line_offset, n_lines; read about ${String(PAGING_HINT_LINES)} ` +
    "lines per page)."
  );
}

function terminalStopReason(reason: string | undefined): string {
  const trimmed = reason?.trim();
  return trimmed === undefined || trimmed.length === 0
    ? "Task already in terminal state"
    : trimmed;
}

async function waitForFirst(
  targets: readonly KimiTask[],
  timeoutMs: number,
  signal: AbortSignal,
  steerSignal?: AbortSignal,
): Promise<{ readonly kind: "completed"; readonly task: KimiTask } | { readonly kind: "timed_out" } | { readonly kind: "steered" }> {
  if (signal.aborted) throw signal.reason;
  if (steerSignal?.aborted) return { kind: "steered" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let onSteer: (() => void) | undefined;
  try {
    return await Promise.race([
      Promise.race(targets.map((task) => task.done.then(() => ({ kind: "completed" as const, task })))),
      new Promise<{ readonly kind: "timed_out" } | { readonly kind: "steered" }>((resolve, reject) => {
        timer = setTimeout(() => {
          resolve({ kind: "timed_out" });
        }, timeoutMs);
        onAbort = () => {
          reject(signal.reason);
        };
        onSteer = () => {
          resolve({ kind: "steered" });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        steerSignal?.addEventListener("abort", onSteer, { once: true });
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    if (onSteer !== undefined) steerSignal?.removeEventListener("abort", onSteer);
  }
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeXmlAttr(value: string): string {
  return escapeXml(value).replaceAll('"', "&quot;");
}

function notificationBody(info: KimiTaskInfo): string {
  const base =
    info.status === "timed_out"
      ? `${info.description} timed out.`
      : info.stopReason
        ? `${info.description} ${info.status === "killed" ? "was stopped" : info.status}. Reason: ${info.stopReason}`
        : `${info.description} ${info.status}.`;
  const timed = `Wall time: ${formatTaskWallTime(info)}\n${base}`;
  if (info.kind !== "agent" || info.status === "completed") return timed;
  if ((info.agentId as string) === info.taskId) return timed;
  const recovery = [
    "",
    `To recover or continue this subagent, call Agent(resume="${info.agentId}", prompt="Pick up where you left off; redo the last tool call if its result was never observed.").`,
    `Use agent_id ("${info.agentId}"), NOT source_id / task_id ("${info.taskId}") — the two look alike but only agent_id is accepted by the resume parameter.`,
    "Add run_in_background=true to keep it backgrounded, or omit it to take the result inline in the current turn.",
    "The subagent retains its full prior context across the restart, but any in-flight tool call lost its result and may need to be redone.",
  ].join("\n");
  return `${timed}${recovery}`;
}

/** Background task completion notification matching Kimi Code, delivered as a new user message turn. */
export function taskCompletionMessage(task: KimiTask): UserMessage {
  const info = task.info();
  const output = task.output(OUTPUT_PREVIEW_BYTES);
  const agentAttr = info.kind === "agent" ? ` agent_id="${escapeXmlAttr(info.agentId)}"` : "";
  const lines = [
    `<notification id="task:${escapeXmlAttr(info.taskId)}:${info.status}" category="task" type="task.${info.status}" source_kind="background_task" source_id="${escapeXmlAttr(info.taskId)}"${agentAttr}>`,
    `Title: Background ${info.kind} ${info.status}`,
    `Severity: ${info.status === "completed" ? "info" : "warning"}`,
    escapeXml(notificationBody(info)),
  ];
  if (output.fullOutputAvailable && output.outputPath !== undefined) {
    lines.push(
      [
        `<output-file path="${escapeXmlAttr(output.outputPath)}" bytes="${String(output.outputSizeBytes)}">`,
        `Read the output file to retrieve the result: ${escapeXml(output.outputPath)}`,
        "</output-file>",
      ].join("\n"),
    );
  } else if (output.preview.length > 0) {
    lines.push(
      [
        `<output-preview bytes="${String(output.previewBytes)}" total_bytes="${String(output.outputSizeBytes)}" truncated="${String(output.truncated)}">`,
        output.truncated
          ? `Showing the last ${String(output.previewBytes)} bytes. No persisted full output is available.`
          : "No persisted full output is available; this preview is the currently buffered task output.",
        escapeXml(output.preview),
        "</output-preview>",
      ].join("\n"),
    );
  }
  lines.push("</notification>");
  return UserMessage.create({
    content: [TextBlock.create({ text: lines.join("\n") })],
    triggersStep: false,
  });
}

export function subscribeTaskNotifications(tasks: KimiTaskRegistry, context: Context): void {
  const unsubscribe = tasks.onFinish((task) => {
    if (!task.detached || task.notificationSuppressed) return;
    context.pending.push(taskCompletionMessage(task));
  });
  onScopeDispose(unsubscribe);
}

export function createTaskListTool(tasks: KimiTaskRegistry) {
  return kimiTool({
      name: "TaskList",
      description: TASK_LIST_DESCRIPTION,
      parameters: taskListParameters,
      execute(args, ctx) {
        const activeOnly = args.active_only ?? true;
        const listed = tasks.list(activeOnly, args.limit ?? DEFAULT_LIST_LIMIT);
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: formatTaskList(listed, activeOnly) })],
        });
      },
    });
}

export function createTaskOutputTool(tasks: KimiTaskRegistry) {
  return kimiTool({
      name: "TaskOutput",
      description: TASK_OUTPUT_DESCRIPTION,
      parameters: taskOutputParameters,
      execute(args, ctx) {
        const task = tasks.task(args.task_id);
        if (task === undefined) throw new Error(`Task not found: ${args.task_id}`);
        const current = task.info();
        const output = task.output(OUTPUT_PREVIEW_BYTES);
        const lines = [
          formatTaskRecord({
            retrievalStatus: isTerminalTaskStatus(current.status) ? "success" : "not_ready",
            ...current,
            outputPath: output.outputPath,
            terminalReason: terminalReason(current),
            outputSizeBytes: output.outputSizeBytes,
            outputPreviewBytes: output.previewBytes,
            outputTruncated: output.truncated,
            fullOutputAvailable: output.fullOutputAvailable,
            fullOutputTool:
              output.fullOutputAvailable && output.outputPath !== undefined ? "Read" : undefined,
            fullOutputHint: fullOutputHint(output),
          }),
          "",
        ];
        if (output.truncated) {
          lines.push(
            output.fullOutputAvailable && output.outputPath !== undefined
              ? `[Truncated. Full output: ${output.outputPath}]`
              : "[Truncated. No persisted full log is available for this task.]",
          );
        }
        lines.push(
          "[output]",
          output.preview.length === 0 ? "[no output available]" : output.preview,
        );
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: lines.join("\n") })],
        });
      },
    });
}

export function createTaskStopTool(tasks: KimiTaskRegistry) {
  return kimiTool({
      name: "TaskStop",
      description: TASK_STOP_DESCRIPTION,
      parameters: taskStopParameters,
      async execute(args, ctx) {
        const task = tasks.task(args.task_id);
        if (task === undefined) throw new Error(`Task not found: ${args.task_id}`);
        const trimmed = args.reason?.trim();
        const reason =
          trimmed === undefined || trimmed.length === 0 ? "Stopped by TaskStop" : trimmed;
        const before = task.info();
        if (isTerminalTaskStatus(before.status)) {
          return ToolResultMessage.create({
            toolCallId: ctx.callId,
            toolName: ctx.toolName,
            content: [
              TextBlock.create({
                text: [
                  `Wall time: ${formatTaskWallTime(before)}`,
                  `task_id: ${before.taskId}`,
                  `status: ${before.status}`,
                  `reason: ${terminalStopReason(before.stopReason)}`,
                ].join("\n"),
              }),
            ],
          });
        }
        const stopped = await task.stop(reason);
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: [
                `Wall time: ${formatTaskWallTime(stopped)}`,
                `task_id: ${stopped.taskId}`,
                `status: ${stopped.status}`,
                `reason: ${stopped.stopReason ?? reason}`,
              ].join("\n"),
            }),
          ],
        });
      },
    });
}

export function createWaitForTool(tasks: KimiTaskRegistry) {
  return kimiTool({
      name: "WaitFor",
      description: WAIT_FOR_DESCRIPTION,
      parameters: waitForParameters,
      async execute(args, ctx) {
        const startedAt = Date.now();
        const timeoutMs = args.timeout * MS_PER_SECOND;
        const runningAtStart = tasks.running();
        let target: KimiTask | undefined;

        if (args.task_id === undefined) {
          if (runningAtStart.length === 0) {
            return ToolResultMessage.create({
              toolCallId: ctx.callId,
              toolName: ctx.toolName,
              content: [
                TextBlock.create({
                  text: [
                    formatPlainObject({ waitStatus: "no_tasks", waitedMs: 0, timeoutMs }),
                    "No background tasks are running, so there is nothing to wait for. Finished tasks report back via automatic notification.",
                  ].join("\n\n"),
                }),
              ],
            });
          }
        } else {
          target = tasks.task(args.task_id);
          if (target === undefined) throw new Error(`Task not found: ${args.task_id}`);
        }

        const targets = target === undefined ? runningAtStart : [target];
        const waitResult = await waitForFirst(targets, timeoutMs, ctx.abortSignal, ctx.acceptRelease());
        const waitedMs = Date.now() - startedAt;

        if (waitResult.kind === "steered") {
          const lines = [
            formatPlainObject({
              waitStatus: "interrupted",
              reason: "steer",
              taskId: args.task_id,
              waitedMs,
              timeoutMs,
            }),
            "The wait was interrupted by a new user message. Running background tasks were not stopped and will still notify you upon completion.",
          ];
          appendStillRunning(lines, tasks);
          return ToolResultMessage.create({
            toolCallId: ctx.callId,
            toolName: ctx.toolName,
            content: [TextBlock.create({ text: lines.join("\n") })],
          });
        }

        if (waitResult.kind === "timed_out") {
          const lines = [
            formatPlainObject({ waitStatus: "timed_out", taskId: args.task_id, waitedMs, timeoutMs }),
            "The wait ended before the task finished — a timeout is not an error. Prefer continuing with other work over waiting again; completion arrives via automatic notification.",
          ];
          appendStillRunning(lines, tasks);
          return ToolResultMessage.create({
            toolCallId: ctx.callId,
            toolName: ctx.toolName,
            content: [TextBlock.create({ text: lines.join("\n") })],
          });
        }

        const finished = waitResult.task;

        const info = finished.info();
        const lines = [
          formatPlainObject({ waitStatus: "completed", taskId: info.taskId, waitedMs, timeoutMs }),
          "",
          "[finished]",
          formatTaskRecord({ ...info, terminalReason: terminalReason(info) }),
        ];
        const extras = targets.filter(
          (task) => task !== finished && isTerminalTaskStatus(task.status),
        );
        if (extras.length > 0) {
          lines.push(
            "",
            "[completed_during_wait]",
            extras.map((task) => formatTaskRecord(task.info())).join("\n---\n"),
            "Use TaskOutput with one of the task_id values above to read the full output.",
          );
        }
        appendStillRunning(lines, tasks);
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: lines.join("\n") })],
        });
      },
    });
}

function appendStillRunning(lines: string[], tasks: KimiTaskRegistry): void {
  const running = tasks.running();
  if (running.length === 0) return;
  lines.push("", "[still_running]", formatTaskList(running.map((task) => task.info()), true));
}

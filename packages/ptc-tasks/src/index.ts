import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { optionalInject } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { onScopeDispose } from "reactivity";

export type PtcTaskStatus = "running" | "completed" | "failed" | "aborted";

export interface PtcTask {
  readonly id: string;
  readonly description: string;
  readonly status: PtcTaskStatus;
  readonly result?: unknown;
  readonly error?: string;
}

export type PtcTaskFn = (
  report: (data: unknown, notify?: boolean) => void,
  signal: AbortSignal,
) => Promise<unknown>;

interface InternalTask {
  readonly id: string;
  readonly description: string;
  readonly abortController: AbortController;
  status: PtcTaskStatus;
  result?: unknown;
  error?: string;
}

const MAX_WAKEUP_RESULT_CHARS = 4000;

function formatError(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const name = "name" in err && err.name ? `${String(err.name)}: ` : "";
    return `${name}${String((err as { message: unknown }).message)}`;
  }
  return String(err);
}

function formatResultPreview(value: unknown): string {
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  if (text.length <= MAX_WAKEUP_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_WAKEUP_RESULT_CHARS)}\n...(truncated; call PtcTasks.get("${""}") or inspect full result)`;
}

function snapshotValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  try {
    return structuredClone(value);
  } catch {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return String(value);
    }
  }
}

function toSnapshot(task: InternalTask): PtcTask {
  return {
    id: task.id,
    description: task.description,
    status: task.status,
    ...(task.result !== undefined ? { result: task.result } : {}),
    ...(task.error !== undefined ? { error: task.error } : {}),
  };
}

export class PtcTasksService {
  private readonly chatControl = optionalInject(ChatControlService);
  private readonly context = optionalInject(Context);
  private readonly tasks = new Map<string, InternalTask>();
  private nextId = 1;
  private disposed = false;

  constructor() {
    onScopeDispose(() => {
      this.disposeAll();
    });
  }

  start(description: string, fn: PtcTaskFn): string {
    if (typeof fn !== "function") {
      throw new Error("PtcTasks.start requires a function.");
    }
    return this.trackExecution(description, (report, signal) => fn(report, signal));
  }

  adopt(
    description: string,
    completion: Promise<unknown>,
    onAbort?: () => void,
  ): string {
    return this.trackExecution(description, (_report, signal) => {
      if (onAbort) {
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
      return completion;
    });
  }

  private trackExecution(
    description: string,
    run: (report: (data: unknown, notify?: boolean) => void, signal: AbortSignal) => Promise<unknown>,
  ): string {
    if (this.disposed) {
      throw new Error("PtcTasksService is disposed.");
    }
    if (typeof description !== "string" || description.trim().length === 0) {
      throw new Error("PtcTasks requires a non-empty description string.");
    }

    const id = `task-${this.nextId++}`;
    const abortController = new AbortController();
    const record: InternalTask = {
      id,
      description: description.trim(),
      abortController,
      status: "running",
    };
    this.tasks.set(id, record);

    const report = (data: unknown, notify = false): void => {
      if (record.status !== "running") return;
      record.result = snapshotValue(data);
      if (notify) {
        this.notifySession(record, "progress");
      }
    };

    void Promise.resolve()
      .then(() => run(report, abortController.signal))
      .then(
        (ret) => {
          if (record.status !== "running") return;
          if (abortController.signal.aborted || this.disposed) {
            record.status = "aborted";
            return;
          }
          if (ret !== undefined) {
            record.result = snapshotValue(ret);
          }
          record.status = "completed";
          this.notifySession(record, "completed");
        },
        (err) => {
          if (record.status !== "running") return;
          if (abortController.signal.aborted || this.disposed) {
            record.status = "aborted";
            return;
          }
          record.status = "failed";
          record.error = formatError(err);
          this.notifySession(record, "failed");
        },
      );

    return id;
  }

  get(id: string): PtcTask | undefined {
    const task = this.tasks.get(id);
    return task ? toSnapshot(task) : undefined;
  }

  list(): readonly PtcTask[] {
    return Array.from(this.tasks.values(), toSnapshot);
  }

  abort(id: string): void {
    const task = this.tasks.get(id);
    if (!task || task.status !== "running") return;
    task.status = "aborted";
    task.abortController.abort(new Error(`Task '${id}' aborted`));
  }

  private notifySession(task: InternalTask, kind: "progress" | "completed" | "failed"): void {
    if (this.disposed || !this.chatControl || !this.context) return;

    const lines = [`[PtcTask ${kind}: ${task.id} (${task.description})]`];
    if (kind === "failed" && task.error !== undefined) {
      lines.push(`error: ${task.error}`);
    }
    if (task.result !== undefined) {
      const preview = formatResultPreview(task.result).replace(
        'PtcTasks.get("")',
        `PtcTasks.get("${task.id}")`,
      );
      lines.push(`result:\n${preview}`);
    }

    const userMessage = UserMessage.create({
      triggersStep: true,
      content: [TextBlock.create({ text: lines.join("\n") })],
    });
    this.context.pending.push(userMessage);
    if (!this.chatControl.isRunning.value) {
      this.chatControl.resume();
    }
  }

  private disposeAll(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const task of this.tasks.values()) {
      if (task.status === "running") {
        task.status = "aborted";
        task.abortController.abort(new Error("Session runtime disposed"));
      }
    }
  }
}

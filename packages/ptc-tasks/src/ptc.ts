import { defineSetup, inject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import type { PtcExecutionContext } from "@harness/ptc-namespaces";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import { PtcTasksService, type PtcTaskFn } from "./index.ts";

const PTC_TASKS_DECLARATIONS = `/**
 * Cross-step background JS tasks (in-memory, scoped to the current session runtime).
 * - start(description, fn) returns the task id immediately so you can finish the current turn without blocking.
 * - Call report(data, notify?) inside fn to update task.result incrementally (preserved if fn throws; kept if fn returns undefined). Pass notify = true to push a progress wakeup mid-flight.
 * - Task completion ("completed") or failure ("failed") automatically wakes your session with status, error, and result preview.
 * - abort(id) cancels a running task cleanly without waking your session.
 */
type PtcTaskStatus = "running" | "completed" | "failed" | "aborted";
interface PtcTask {
  readonly id: string;
  readonly description: string;
  readonly status: PtcTaskStatus;
  readonly result?: unknown;
  readonly error?: string;
}
declare const PtcTasks: {
  start(
    description: string,
    fn: (report: (data: unknown, notify?: boolean) => void, signal: AbortSignal) => Promise<unknown>,
  ): Promise<string>;
  get(id: string): Promise<PtcTask | undefined>;
  list(): Promise<readonly PtcTask[]>;
  abort(id: string): Promise<void>;
};`;

export const usePtcTasksNamespace = defineSetup(() => {
  const tasks = inject(PtcTasksService);

  usePtcNamespace({
    name: "PtcTasks",
    description:
      "Run cross-step background JS tasks with live progress reporting (report(data)) and completion/failure session wakeups.",
    declarations: PTC_TASKS_DECLARATIONS,
    create: (ctx: PtcExecutionContext) => ({
      start: async (description: string, fn: PtcTaskFn) => {
        const id = tasks.start(description, fn);
        ctx.log({
          type: "info",
          op: "start",
          blocks: [TextBlock.create({ text: `started ${id}: ${description}` })],
        });
        return id;
      },
      get: async (id: string) => tasks.get(id),
      list: async () => tasks.list(),
      abort: async (id: string) => {
        tasks.abort(id);
        ctx.log({
          type: "warn",
          op: "abort",
          blocks: [TextBlock.create({ text: `aborted ${id}` })],
        });
      },
    }),
  });
});

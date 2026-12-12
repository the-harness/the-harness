import { BatchMeta, Context } from "@harness/context";
import { onServiceInit, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { shallowRef, watch, type ShallowRef } from "reactivity";
import { z } from "zod";
import { dshTool } from "@harness/dsh-tool";

export type DshTodoStatus = "pending" | "in_progress" | "completed";

export interface DshTodoItem {
  readonly content: string;
  readonly status: DshTodoStatus;
}

export const DshTodoStateField = BatchMeta.defineField(
  "dsh:todo:items",
  z.array(
    z.object({
      content: z.string(),
      status: z.enum(["pending", "in_progress", "completed"]),
    }),
  ),
);

export class DshTodoService {
  private readonly context = optionalInject(Context);
  readonly todos: ShallowRef<readonly DshTodoItem[]> = shallowRef([]);

  constructor() {
    watch(
      this.todos,
      (items) => {
        this.context?.pending.meta.set(DshTodoStateField, [...items]);
      },
      { flush: "sync" },
    );
    onServiceInit(async () => {
      const recovered = await this.readFromContext();
      if (recovered !== undefined) {
        this.todos.value = [...recovered];
      }
    });
  }

  set(items: readonly DshTodoItem[]): {
    readonly pending: number;
    readonly inProgress: number;
    readonly completed: number;
  } {
    this.todos.value = [...items];
    return countTodos(items);
  }

  private async readFromContext(): Promise<readonly DshTodoItem[] | undefined> {
    if (!this.context) return undefined;
    const pending = this.context.pending.meta.get(DshTodoStateField);
    if (pending !== undefined) return pending;
    for await (const batch of this.context.readBackward()) {
      const state = batch.meta.get(DshTodoStateField);
      if (state !== undefined) return state;
    }
    return undefined;
  }
}

export const todoWriteParameters = z.object({
  todos: z
    .array(
      z.object({
        content: z.string().describe("What the task is — a short imperative line."),
        status: z
          .enum(["pending", "in_progress", "completed"])
          .describe("pending (not started) | in_progress (now) | completed (done)."),
      }),
    )
    .describe("The COMPLETE task list, replacing any previous list."),
});

const TODO_WRITE_DESCRIPTION =
  "Record and update a task list to plan multi-step work and show progress; skip it for trivial single-step tasks. Add one todo per concrete step before you start. While work remains, keep the todos being worked on `in_progress`, several only when work runs in parallel. Mark each todo `completed` as soon as it is done.";

export function createTodoWriteTool(todoService?: DshTodoService) {
  return dshTool({
    name: "todo_write",
    description: TODO_WRITE_DESCRIPTION,
    parameters: todoWriteParameters,
    execute(args) {
      const counts = todoService
        ? todoService.set(args.todos)
        : countTodos(args.todos);
      return [
        TextBlock.create({
          text: `Updated todo list: ${counts.pending} pending, ${counts.inProgress} in progress, ${counts.completed} completed.`,
        }),
      ];
    },
  });
}

function countTodos(items: readonly DshTodoItem[]) {
  let pending = 0;
  let inProgress = 0;
  let completed = 0;
  for (const item of items) {
    if (item.status === "pending") pending += 1;
    else if (item.status === "in_progress") inProgress += 1;
    else completed += 1;
  }
  return { pending, inProgress, completed };
}

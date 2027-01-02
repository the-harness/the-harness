import { Context, ContextState } from "@harness/context";
import { optionalInject } from "@harness/di";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { computed, shallowRef, type WritableComputedRef } from "reactivity";
import { z } from "zod";
import { dshTool } from "@harness/dsh-tool";

export type DshTodoStatus = "pending" | "in_progress" | "completed";

export interface DshTodoItem {
  readonly content: string;
  readonly status: DshTodoStatus;
}

export const DshTodoStateField = ContextState.defineField(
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
  private readonly fallback = shallowRef<readonly DshTodoItem[]>([]);
  readonly todos: WritableComputedRef<readonly DshTodoItem[]> = computed({
    get: () =>
      this.context ? (this.context.state.get(DshTodoStateField) ?? []) : this.fallback.value,
    set: (items) => {
      if (this.context) this.context.state.set(DshTodoStateField, [...items]);
      else this.fallback.value = [...items];
    },
  });

  set(items: readonly DshTodoItem[]): {
    readonly pending: number;
    readonly inProgress: number;
    readonly completed: number;
  } {
    this.todos.value = [...items];
    return countTodos(items);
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
    execute(args, ctx) {
      const counts = todoService
        ? todoService.set(args.todos)
        : countTodos(args.todos);
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({
            text: `Updated todo list: ${counts.pending} pending, ${counts.inProgress} in progress, ${counts.completed} completed.`,
          }),
        ],
      });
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

import { ChatSession } from "@harness/chat-session";
import { inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { shallowRef, type ShallowRef } from "reactivity";
import { z } from "zod";
import { dshTool } from "@harness/dsh-tool";

export type DshTodoStatus = "pending" | "in_progress" | "completed";

export interface DshTodoItem {
  readonly content: string;
  readonly status: DshTodoStatus;
}

export class DshTodoService {
  private readonly chat = optionalInject(ChatSession);
  readonly todos: ShallowRef<readonly DshTodoItem[]> = shallowRef([]);

  constructor() {
    this.chat?.hooks.runEnd.use((_end, next) => {
      next();
      this.todos.value = [];
    });
  }

  set(items: readonly DshTodoItem[]): {
    readonly pending: number;
    readonly inProgress: number;
    readonly completed: number;
  } {
    this.todos.value = [...items];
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

export function useTodoWriteTool(): void {
  const toolCall = inject(ToolCallService);
  const todoService = optionalInject(DshTodoService);

  toolCall.useTool(
    dshTool({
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
    }),
  );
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

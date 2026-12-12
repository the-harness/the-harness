import { BatchMeta, Context } from "@harness/context";
import { onServiceInit, optionalInject } from "@harness/di";
import { shallowReactive, watch } from "reactivity";
import { z } from "zod";

export type KimiTodoStatus = "pending" | "in_progress" | "done";

export interface KimiTodoItem {
  readonly title: string;
  readonly status: KimiTodoStatus;
}

export interface KimiTodoProgress {
  readonly total: number;
  readonly done: number;
  readonly open: number;
  readonly inProgress: readonly KimiTodoItem[];
}

export const KimiTodoStateField = BatchMeta.defineField(
  "kimi:todo:items",
  z.array(
    z.object({
      title: z.string(),
      status: z.enum(["pending", "in_progress", "done"]),
    }),
  ),
);

export class KimiTodoService {
  private readonly context = optionalInject(Context);
  readonly todos: KimiTodoItem[] = shallowReactive([]);

  constructor() {
    watch(
      () => [...this.todos],
      (items) => {
        this.context?.pending.meta.set(KimiTodoStateField, items);
      },
      { flush: "sync" },
    );
    onServiceInit(async () => {
      const recovered = await this.readFromContext();
      if (recovered !== undefined) {
        this.todos.splice(
          0,
          this.todos.length,
          ...recovered.map((todo) => ({ title: todo.title, status: todo.status })),
        );
      }
    });
  }

  private async readFromContext(): Promise<readonly KimiTodoItem[] | undefined> {
    if (!this.context) return undefined;
    const pending = this.context.pending.meta.get(KimiTodoStateField);
    if (pending !== undefined) return pending;
    for await (const batch of this.context.readBackward()) {
      const state = batch.meta.get(KimiTodoStateField);
      if (state !== undefined) return state;
    }
    return undefined;
  }
}

export function todoProgress(todos: readonly KimiTodoItem[]): KimiTodoProgress {
  const done = todos.filter((todo) => todo.status === "done").length;
  return {
    total: todos.length,
    done,
    open: todos.length - done,
    inProgress: todos.filter((todo) => todo.status === "in_progress"),
  };
}

export function renderTodoList(
  todos: readonly KimiTodoItem[],
  title = "Current todo list:",
): string {
  if (todos.length === 0) return "Todo list is empty.";
  return [title, ...todos.map((todo) => `  [${todo.status}] ${todo.title}`)].join("\n");
}

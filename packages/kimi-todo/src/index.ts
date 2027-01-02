import { Context, ContextState } from "@harness/context";
import { optionalInject } from "@harness/di";
import { shallowRef } from "reactivity";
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

export const KimiTodoStateField = ContextState.defineField(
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
  private readonly fallback = shallowRef<readonly KimiTodoItem[]>([]);

  get todos(): readonly KimiTodoItem[] {
    return this.context ? (this.context.state.get(KimiTodoStateField) ?? []) : this.fallback.value;
  }

  set(items: readonly KimiTodoItem[]): void {
    const next = items.map((todo) => ({ title: todo.title, status: todo.status }));
    if (this.context) this.context.state.set(KimiTodoStateField, next);
    else this.fallback.value = next;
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

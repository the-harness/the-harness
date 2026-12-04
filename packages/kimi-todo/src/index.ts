import { inject, useServices } from "@harness/di";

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

/** 会话内共享的 TODO 状态：`useKimiTodo()` 提供，任意 service 可 inject 读取。 */
export class KimiTodoService {
  #todos: readonly KimiTodoItem[] = [];

  get todos(): readonly KimiTodoItem[] {
    return this.#todos;
  }

  replace(todos: readonly KimiTodoItem[]): void {
    this.#todos = todos.map((todo) => ({ title: todo.title, status: todo.status }));
  }

  clear(): void {
    this.#todos = [];
  }
}

export function useKimiTodo(): KimiTodoService {
  useServices([KimiTodoService]);
  return inject(KimiTodoService);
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

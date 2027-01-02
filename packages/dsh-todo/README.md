```ts
class DshTodoService {
  readonly todos: WritableComputedRef<readonly DshTodoItem[]>;
  set(items: readonly DshTodoItem[]): {
    readonly pending: number;
    readonly inProgress: number;
    readonly completed: number;
  };
}

const useTodoWriteTool: () => void; // @harness/dsh-todo/setups: registers todo_write tool
```

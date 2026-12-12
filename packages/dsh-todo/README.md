```ts
class DshTodoService {
  readonly todos: ShallowRef<readonly DshTodoItem[]>;
  set(items: readonly DshTodoItem[]): {
    readonly pending: number;
    readonly inProgress: number;
    readonly completed: number;
  };
}

const useDshTodoRunEndHook: () => void; // @harness/dsh-todo/setups: attaches runEnd hook to clear todos
const useTodoWriteTool: () => void; // @harness/dsh-todo/setups: registers todo_write tool
```

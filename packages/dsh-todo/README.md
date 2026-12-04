```ts
class DshTodoService {
  get items(): readonly DshTodoItem[];
  replace(items: readonly DshTodoItem[]): void;
  clear(): void;
}

function useTodoWriteTool(): void; // 注册 todo_write 工具
```

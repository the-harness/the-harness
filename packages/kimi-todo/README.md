```ts
interface KimiTodoItem {
  readonly title: string;
  readonly status: KimiTodoStatus; // pending | in_progress | done
}

class KimiTodoService {
  readonly todos: readonly KimiTodoItem[]; // reactive TODO list backed by Context.state
  set(items: readonly KimiTodoItem[]): void;
}

function todoProgress(todos: readonly KimiTodoItem[]): KimiTodoProgress; // total / done / pending / in-progress summary
function renderTodoList(todos: readonly KimiTodoItem[], title?: string): string; // Kimi Code formatted list text
```

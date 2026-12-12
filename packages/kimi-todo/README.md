```ts
interface KimiTodoItem {
  readonly title: string;
  readonly status: KimiTodoStatus; // pending | in_progress | done
}

class KimiTodoService {
  readonly todos: KimiTodoItem[]; // reactive TODO list (shallowReactive array), mutable and watchable directly
}

const useKimiTodoContextHook: () => void; // @harness/kimi-todo/setups: attaches batch hook to persist todo state

function todoProgress(todos: readonly KimiTodoItem[]): KimiTodoProgress; // total / done / pending / in-progress summary
function renderTodoList(todos: readonly KimiTodoItem[], title?: string): string; // Kimi Code formatted list text
```

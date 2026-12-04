```ts
interface KimiTodoItem {
  readonly title: string;
  readonly status: KimiTodoStatus; // pending | in_progress | done
}

class KimiTodoService {
  readonly todos: readonly KimiTodoItem[]; // 当前列表，保持模型给出的顺序
  replace(todos: readonly KimiTodoItem[]): void; // 整表替换
  clear(): void; // 清空
}

function useKimiTodo(): KimiTodoService; // 在当前 EffectScope 中提供并返回 TODO 服务
function todoProgress(todos: readonly KimiTodoItem[]): KimiTodoProgress; // 总数 / 完成数 / 未完成数 / 进行中项
function renderTodoList(todos: readonly KimiTodoItem[], title?: string): string; // Kimi Code 的列表文本
```

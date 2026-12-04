```ts
interface CommandMeta {
  readonly title?: string;
  readonly category?: string;
  readonly icon?: string;
  readonly shortcut?: QuickAccessShortcut;
}

interface CommandEntry {
  readonly id: string;
  readonly meta?: CommandMeta;
}

class UiCommandsService {
  readonly commands: ComputedRef<readonly CommandEntry[]>;
  useCommand(id: string, handler: (...args: any[]) => unknown, meta?: CommandMeta): void; // 在当前 EffectScope 中注册命令，随 Scope 自动注销
  execute<T = unknown>(id: string, ...args: any[]): Promise<T | undefined>;
  has(id: string): boolean;
}
```

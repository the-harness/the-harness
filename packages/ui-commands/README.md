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
  useCommand(id: string, handler: (...args: any[]) => unknown, meta?: CommandMeta): void; // Register command in current EffectScope; auto-unregisters with Scope
  execute<T = unknown>(command: string | CommandEntry, ...args: any[]): Promise<T | undefined>; // By ID uses current registration; by entry executes only the registration that published it
  has(id: string): boolean;
}
```

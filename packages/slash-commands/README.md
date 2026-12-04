```ts
export class SlashCommandRegistry {
  // Hook slots for extending slash command collection.
  readonly hooks: {
    readonly collect: HookSlot<void, readonly ChatSlashCommand[]>;
  };
  // Reactive list of all collected slash commands.
  readonly commands: ComputedRef<readonly ChatSlashCommand[]>;
  execute(name: string, args?: string): Promise<boolean>;
}

// @harness/slash-commands/handlers
function useSlashCommandsHandlers(): void; // 在 session Scope 中注册 SlashCommandsStateSyncContract 与 SlashCommandsRpcContract

// @harness/slash-commands/ui
interface UiSlashCommand {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly requiresArgs?: boolean;
  readonly execute: (args?: string) => void | Promise<void>;
}

// 可拓展接口：收集当前会话的前端斜杠命令
interface UiSlashCommandsHooks {
  readonly collect: HookSlot<void, readonly UiSlashCommand[]>;
}

class UiSlashCommandsService {
  readonly hooks: UiSlashCommandsHooks;
  readonly commands: ComputedRef<readonly UiSlashCommand[]>;
  execute(name: string, args?: string): Promise<boolean>;
}

const SlashCommandMenu: Component<{ items: readonly UiSlashCommand[]; activeIndex: number }>;
```

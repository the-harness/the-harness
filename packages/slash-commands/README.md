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

// @harness/slash-commands/setups
function useSlashCommandsStateSyncHandlers(): void; // Register SlashCommandsStateSyncContract in session Scope
function useSlashCommandsRpcHandlers(): void; // Register SlashCommandsRpcContract in session Scope

// @harness/slash-commands/ui
interface UiSlashCommand {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly requiresArgs?: boolean;
  readonly execute: (args?: string) => void | Promise<void>;
}

// Extensible interface: collects frontend slash commands for the current session
interface UiSlashCommandsHooks {
  readonly collect: HookSlot<void, readonly UiSlashCommand[]>;
}

class UiSlashCommandsService {
  readonly hooks: UiSlashCommandsHooks;
  readonly commands: ComputedRef<readonly UiSlashCommand[]>;
  execute(name: string, args?: string): Promise<boolean>;
}

const SlashCommandMenu: Component<{
  id?: string; // Stable ID for the menu and its options so the input control can associate the active suggestion.
  items: readonly UiSlashCommand[];
  activeIndex: number;
  onSelect?: (command: UiSlashCommand) => void;
  onHover?: (index: number) => void;
  onDismiss?: () => void; // Fired when Escape is pressed inside the menu.
}>;
```

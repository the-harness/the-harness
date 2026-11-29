```ts
export class SlashCommandRegistry {
  // Hook slots for extending slash command collection.
  readonly hooks: {
    readonly collect: HookSlot<void, readonly ChatSlashCommand[]>;
  };
  // Reactive list of all collected slash commands.
  readonly commands: ComputedRef<readonly ChatSlashCommand[]>;
}
```

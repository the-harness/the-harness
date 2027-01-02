```ts
class ThePromptService {
  readSections(): Readonly<Record<string, string>>; // Build current PTC system prompt sections from cwd, AGENTS.md, and skills
  prepare(messages: readonly Message[]): readonly SystemMessage[]; // Diff current sections against history and emit SystemMessage updates
  resolveCompactionBudget(): number | undefined; // Compute compaction token budget from current model context window
  onPrepareMessages(history: readonly Message[], next: (history: readonly Message[]) => Promise<readonly Message[]>): Promise<readonly Message[]>; // Sync system prompt updates into pending messages
}

// @harness/the-prompt/setups
const useThePromptPrepareMessagesHook: () => void; // Wire ThePromptService.onPrepareMessages into ModelInput.hooks.build
```

```ts
class CompactionUsageSource extends ModelUsageSource {
  readonly strategy?: string;
}

class DshCompactionSummaryMessage extends UserMessage {
  readonly from: number;
  readonly to: number;
}

// Extensible: hooks are effect-scoped
interface DshCompactionHooks {
  readonly systemPrompt: HookSlot<void, string | undefined>; // system prompt counted in size estimates and sent with the summary request
}

class DshCompactionService {
  readonly hooks: DshCompactionHooks;
  readonly slices: CompactionSliceTable<DshCompactionSlice>;
  readonly needsSystemRebuild: boolean;
  consumeSystemRebuild(): boolean; // consumes and resets the system prompt rebuild flag
  activeMessages(upToIndex?: number): Promise<Message[]>; // committed window the model sees: latest slice + newer entries
  estimateActiveSize(upToIndex?: number, options?: { readonly systemPrompt?: string; readonly tools?: readonly ToolDeclaration[] }): Promise<number>; // estimates token count of the current active context
  compact(options?: DshCompactionRunOptions): Promise<DshCompactionSlice | undefined>; // prunes tool results and runs summary compaction
}

class DshModelInput extends ModelInput {} // ModelInput that compacts past the model-derived threshold before loading and loads activeMessages()

const useDshCompactSlashCommand: () => void; // @harness/dsh-compaction/setups: registers /compact slash command
const useDshCompactionHandleErrorHook: () => void; // @harness/dsh-compaction/setups: attaches DSH overflow retry compaction hook
```

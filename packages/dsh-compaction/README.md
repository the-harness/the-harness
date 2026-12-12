```ts
class DshCompactionSummaryMessage extends UserMessage {
  readonly from: number;
  readonly to: number;
}

class DshCompactionService {
  readonly needsSystemRebuild: boolean;
  consumeSystemRebuild(): boolean; // consumes and resets the system prompt rebuild flag
  estimateActiveSize(upToIndex?: number): Promise<number>; // estimates token count of the current active context
  compact(options?: DshCompactionRunOptions): Promise<DshCompactionSlice | undefined>; // prunes tool results and runs summary compaction
}

const useDshCompactSlashCommand: (options?: DshCompactionOptions) => void; // @harness/dsh-compaction/setups: registers /compact slash command
const useDshCompactionConstructMessagesHook: (options?: DshCompactionOptions) => void; // @harness/dsh-compaction/setups: attaches DSH threshold compaction and slice reconstruction hook
const useDshCompactionHandleErrorHook: (options?: DshCompactionOptions) => void; // @harness/dsh-compaction/setups: attaches DSH overflow retry compaction hook
```

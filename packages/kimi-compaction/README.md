```ts
interface KimiCompactionConfig {
  readonly triggerRatio: number; // default 0.85
  readonly blockRatio: number; // default 0.85
  readonly reservedContextSize: number; // default 50000
  readonly maxCompactionPerTurn: number; // default Infinity
  readonly maxOverflowCompactionAttempts: number; // default 3
  readonly maxRecentMessages: number; // default 4
  readonly maxRecentSizeRatio: number; // default 0.2
  readonly userMessageBudgetTokens: number; // default 20000
  readonly userMessageHeadTokens: number; // default 2000
  readonly overflowShrinkRatios: readonly number[]; // default [0.7, 0.5, 0.35]
}

class KimiCompactionService {
  readonly config: KimiCompactionConfig;
  readonly slices: CompactionSliceTable<KimiCompactionSlice>;
  shouldCompact(usedSize: number, maxSize?: number): boolean; // trigger threshold
  shouldBlock(usedSize: number, maxSize?: number): boolean; // blockRatio / reserved threshold
  readonly checkAfterStep: boolean; // true when triggerRatio differs from blockRatio
  settle(signal?: AbortSignal): Promise<void>; // waits for any in-flight compaction (including /compact)
  compact(throughIndex?: number, options?: KimiCompactionOptions): Promise<KimiCompactionSlice | undefined>; // produces a slice and writes it to the last replaced message; manual compacts through the end
  latestSlice(upToIndex?: number): Promise<KimiCompactionSlice | undefined>; // reads the latest saved slice
  activeMessages(upToIndex?: number): Promise<Message[]>; // committed window the model sees: latest slice + newer entries
  estimateActiveSize(upToIndex?: number): Promise<number>; // estimates tokens in the current active window
}

class KimiModelInput extends ModelInput {} // ModelInput that compacts past the threshold before loading and loads activeMessages()

class KimiCompactionLimitError extends Error {} // per-turn auto-compaction exceeded limit

const useKimiCompactSlashCommand: () => void; // registers /compact slash command
const useKimiCompactionHandleOutputHook: () => void; // registers post-step early compaction hook
const useKimiCompactionHandleErrorHook: () => void; // registers context-overflow compaction and retry hook

class KimiWireJournal {
  readonly journalPath: string; // event journal path
  windows(): readonly WireWindow[]; // recorded compaction window line numbers
  record(messages: readonly Message[], summary: string): WireWindow | undefined; // appends replaced messages and compaction record
}

function renderRecoveryFooter(pointer: RecoveryPointer): string; // Context Recovery footer appended to summary
function renderCompactionInstruction(customInstruction?: string): string; // Kimi compaction instruction
function buildSummaryText(summary: string): string; // summary prefix + body
function selectUserMessages(messages: readonly UserMessage[], maxTokens?, headTokens?): UserMessageSelection<UserMessage>; // user message retention policy
function estimateMessageTokens(message: Message): number; // Kimi token estimation

class CompactionUsageSource extends ModelUsageSource {
  readonly strategy?: string;
}

class KimiCompactionSummaryMessage extends UserMessage {}
class KimiCompactionContinuationMessage extends UserMessage {}
class KimiCompactionElisionMessage extends UserMessage {}
```

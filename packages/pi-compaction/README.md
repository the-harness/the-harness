```ts
class CompactionUsageSource extends ModelUsageSource {
  readonly strategy?: string;
}

class CompactionSummaryMessage extends UserMessage {
  readonly from: number;
  readonly to: number;
  readonly summary?: string;
  readonly usage?: LlmUsage;
}

interface CompactionSlice {
  readonly from: number;
  readonly to: number; // Highest compacted message index
  readonly systemMessages: readonly SystemMessage[]; // System messages preserved within the compacted range
  readonly messages: readonly Message[]; // Compacted output messages (contains summary by default; hooks.compact may append more)
}

interface CompactionOptions {
  readonly signal?: AbortSignal;
  readonly customInstructions?: string;
  readonly keepRecentTokens?: number; // recent tokens retained by this request
  readonly reason?: CompactionReason;
}

interface CompactionInput extends CompactionOptions {
  readonly messages: readonly Message[]; // Message sequence to compact (previous slice.messages plus new messages)
  readonly throughIndex: number;
}

interface CompactionHooks { // Extensible
  readonly estimateSize: HookSlot<number, Promise<number>>; // Estimate active window token count up to the given message index
  readonly run: HookSlot<CompactionInput, Promise<CompactionSlice | undefined>>; // Wraps summary generation and slice persistence for a determined cut point
  readonly compact: HookSlot<CompactionInput, Promise<readonly Message[]>>; // Compacts message stream (outer hooks may extract custom messages and append after result)
}

class PiCompactionService {
  readonly hooks: CompactionHooks;
  keepRecentTokens: number;
  autoEnabled: boolean;
  maxActiveTokens?: number; // Caller override for auto-compaction active window threshold
  backgroundTokens?: number; // Caller override for background pre-compaction margin; 0 disables pre-compaction
  readonly slices: CompactionSliceTable<CompactionSlice>;
  latestSlice(upToIndex?: number): Promise<CompactionSlice | undefined>;
  estimateActiveSize(upToIndex?: number): Promise<number>;
  compact(throughIndex?: number, options?: CompactionOptions): Promise<CompactionSlice | undefined>;
  formatCompactionSummary(summary: string): string; // Wrap compaction summary in pi-compatible <summary> template
  formatBranchSummary(summary: string): string; // Wrap branch summary in pi-compatible <summary> template
}

const useCompactionConstructMessagesHook: (options?: UseCompactionOptions) => void; // @harness/pi-compaction/setups: attach auto-compaction and slice reconstruction hook to AgentLoop.hooks.constructMessages
const useCompactionHandleErrorHook: () => void; // @harness/pi-compaction/setups: attach overflow compaction hook to AgentLoop.hooks.handleError

interface UseCompactionOptions {
  readonly maxTokens?: number; // Proactive compaction threshold (active window tokens); if omitted, compacts only on context overflow errors
  readonly keepRecentTokens?: number; // Recent tokens preserved after compaction, default 20000
  readonly backgroundTokens?: number; // Margin before maxTokens to trigger background pre-compaction, default 32768
}
```

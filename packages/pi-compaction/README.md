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
  readonly maxTokens: HookSlot<void, number | undefined>; // Proactive compaction threshold read by PiModelInput on each request; undefined compacts only on overflow
}

class PiCompactionService {
  readonly hooks: CompactionHooks;
  keepRecentTokens: number;
  autoEnabled: boolean;
  backgroundTokens: number; // Margin before maxTokens that triggers background pre-compaction, default 32768; 0 disables it
  readonly slices: CompactionSliceTable<CompactionSlice>;
  latestSlice(upToIndex?: number): Promise<CompactionSlice | undefined>;
  activeMessages(upToIndex?: number): Promise<Message[]>; // committed window the model sees: latest slice + newer entries
  estimateActiveSize(upToIndex?: number): Promise<number>;
  compact(throughIndex?: number, options?: CompactionOptions): Promise<CompactionSlice | undefined>;
  formatCompactionSummary(summary: string): string; // Wrap compaction summary in pi-compatible <summary> template
  formatBranchSummary(summary: string): string; // Wrap branch summary in pi-compatible <summary> template
}

class PiModelInput extends ModelInput {} // ModelInput that compacts past hooks.maxTokens before loading, loads activeMessages()

const useCompactionHandleErrorHook: () => void; // @harness/pi-compaction/setups: attach overflow compaction hook to AgentLoop.hooks.handleError

```

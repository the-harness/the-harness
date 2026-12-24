```ts
const SUMMARIZATION_PROMPT: string; // codex compaction trigger message (raw `prompts/templates/compact/prompt.md`)
const SUMMARY_PREFIX: string; // codex summary prefix (raw `prompts/templates/compact/summary_prefix.md`)

function formatCodexSummary(summary: string): string; // `${SUMMARY_PREFIX}\n${summary}`
function defaultIsContextOverflowError(errorMessage: string): boolean; // returns whether an error message indicates context overflow

class CompactionUsageSource extends ModelUsageSource {
  readonly strategy?: string;
}

class CodexCompactionSummaryMessage extends UserMessage {
  readonly from: number;
  readonly to: number;
  readonly summary?: string;
  readonly usage?: LlmUsage;
}

interface CodexCompactionSlice {
  readonly from: number;
  readonly to: number;
  readonly systemMessages: readonly SystemMessage[];
  readonly messages: readonly Message[];
}

interface CodexCompactionRunOptions {
  readonly signal?: AbortSignal;
  readonly customInstructions?: string;
  readonly reason?: CompactionReason;
  readonly throughIndex?: number;
}

interface CodexCompactionInput extends CodexCompactionRunOptions {
  readonly messages: readonly Message[];
  readonly throughIndex: number;
}

/** Extensible. */
interface CodexCompactionHooks {
  readonly run: HookSlot<CodexCompactionInput, Promise<CodexCompactionSlice | undefined>>;
  readonly compact: HookSlot<CodexCompactionInput, Promise<readonly Message[]>>;
}

interface CodexCompactionOptions {
  readonly baseInstructions?: () => string | undefined; // system prompt for summarization requests
  readonly compactPrompt?: string; // overrides the default SUMMARIZATION_PROMPT trigger message
  readonly keepRecentUserTokens?: number; // token budget of recent real user messages kept after compaction; default 20000
  readonly maxTokens?: number; // auto-compaction threshold for useCodexCompaction
}

class CodexCompactionService {
  readonly hooks: CodexCompactionHooks;
  readonly slices: CompactionSliceTable<CodexCompactionSlice>;
  readActiveWindow(upToIndex?: number): Promise<{ readonly slice: CodexCompactionSlice | undefined; readonly tailEntries: readonly ContextEntry[] }>;
  latestSlice(upToIndex?: number): Promise<CodexCompactionSlice | undefined>; // latest compaction slice up to upToIndex
  estimateActiveSize(upToIndex?: number): Promise<number>;
  compact(options?: CodexCompactionRunOptions): Promise<CodexCompactionSlice | undefined>;
}

const useCodexCompactionConstructMessagesHook: (options?: CodexCompactionOptions) => void; // @harness/codex-compaction/setups: attaches codex threshold compaction and slice reconstruction hook
const useCodexCompactionHandleErrorHook: () => void; // @harness/codex-compaction/setups: attaches codex overflow retry compaction hook
```

```ts
const SUMMARIZATION_PROMPT: string; // codex 压缩触发消息（`prompts/templates/compact/prompt.md` 原文）
const SUMMARY_PREFIX: string; // codex 摘要前缀（`prompts/templates/compact/summary_prefix.md` 原文）

function formatCodexSummary(summary: string): string; // `${SUMMARY_PREFIX}\n${summary}`
function defaultIsContextOverflowError(errorMessage: string): boolean; // 判断错误消息是否为上下文溢出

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

const CodexCompactionSliceField: BatchMetaField<CodexCompactionSlice>; // 挂载在 batch.meta 上的 codex 压缩切片

interface CodexCompactionRunOptions {
  readonly signal?: AbortSignal;
  readonly customInstructions?: string;
  readonly reason?: "manual" | "threshold" | "overflow";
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
  readonly baseInstructions?: () => string | undefined; // 摘要请求的 system prompt
  readonly compactPrompt?: string; // 覆盖默认的 SUMMARIZATION_PROMPT 触发消息
  readonly keepRecentUserTokens?: number; // 压缩后保留的最近真实用户消息 token 预算，默认 20000
  readonly maxTokens?: number; // useCodexCompaction 的自动压缩阈值
  readonly isContextOverflowError?: (errorMessage: string) => boolean; // 自定义上下文溢出判断
}

class CodexCompactionService {
  readonly hooks: CodexCompactionHooks;
  readActiveWindow(upToIndex?: number): Promise<{ readonly slice: CodexCompactionSlice | undefined; readonly tailBatches: readonly ContextBatch[] }>;
  latestSlice(upToIndex?: number): Promise<CodexCompactionSlice | undefined>; // 截至 upToIndex 的最近压缩切片
  estimateActiveSize(upToIndex?: number): Promise<number>;
  compact(options?: CodexCompactionRunOptions): Promise<CodexCompactionSlice | undefined>;
}

function useCodexCompaction(options?: CodexCompactionOptions): void; // 在当前 EffectScope 中挂载 codex 自动压缩
```

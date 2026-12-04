```ts
interface KimiCompactionConfig {
  readonly triggerRatio: number; // 默认 0.85
  readonly blockRatio: number; // 默认 0.85
  readonly reservedContextSize: number; // 默认 50000
  readonly maxCompactionPerTurn: number; // 默认 Infinity
  readonly maxOverflowCompactionAttempts: number; // 默认 3
  readonly maxRecentMessages: number; // 默认 4
  readonly maxRecentSizeRatio: number; // 默认 0.2
  readonly userMessageBudgetTokens: number; // 默认 20000
  readonly userMessageHeadTokens: number; // 默认 2000
  readonly overflowShrinkRatios: readonly number[]; // 默认 [0.7, 0.5, 0.35]
}

class KimiCompactionService {
  readonly config: KimiCompactionConfig;
  shouldCompact(usedSize: number, maxSize?: number): boolean; // 触发阈值
  shouldBlock(usedSize: number, maxSize?: number): boolean; // blockRatio / 预留阈值
  readonly checkAfterStep: boolean; // triggerRatio 与 blockRatio 不一致时为 true
  settle(): Promise<void>; // 等待进行中的压缩（含 /compact）
  compact(throughIndex?: number, options?: KimiCompactionOptions): Promise<KimiCompactionSlice | undefined>; // 生成切片并写入最后被替换的批次；manual 会压缩到末尾
  latestSlice(upToIndex?: number): Promise<KimiCompactionSlice | undefined>; // 读取已保存的切片
  estimateActiveSize(upToIndex?: number): Promise<number>; // 当前活动窗口的 token 估算
}

class KimiCompactionLimitError extends Error {} // 单轮自动压缩超过上限

function useKimiCompaction(): void; // 把压缩接入 AgentLoop：请求前按阈值压缩、溢出后压缩并重试

class KimiWireJournal {
  readonly journalPath: string; // 事件日志路径
  windows(): readonly WireWindow[]; // 已记录的压缩窗口行号
  record(messages: readonly Message[], summary: string): WireWindow | undefined; // 追加被替换的消息与压缩记录
}

function renderRecoveryFooter(pointer: RecoveryPointer): string; // 摘要末尾的 Context Recovery 脚注
function renderCompactionInstruction(customInstruction?: string): string; // Kimi 的压缩指令
function buildSummaryText(summary: string): string; // 摘要前缀 + 正文
function selectUserMessages(messages: readonly UserMessage[], maxTokens?, headTokens?): UserMessageSelection<UserMessage>; // 用户消息保留策略
function estimateMessageTokens(message: Message): number; // Kimi 的 token 估算

class KimiCompactionSummaryMessage extends UserMessage {}
class KimiCompactionContinuationMessage extends UserMessage {}
class KimiCompactionElisionMessage extends UserMessage {}
```

```ts
class DshCompactionSummaryMessage extends UserMessage {
  readonly from: number;
  readonly to: number;
}

class DshCompactionService {
  readonly needsSystemRebuild: boolean;
  consumeSystemRebuild(): boolean; // 消费并重置系统提示词重建标记
  estimateActiveSize(upToIndex?: number): Promise<number>; // 估算当前活跃上下文 token 数
  compact(options?: DshCompactionRunOptions): Promise<DshCompactionSlice | undefined>; // 执行工具结果裁剪与摘要压缩
}

function useDshCompaction(options?: {
  readonly maxTokens?: () => number | undefined;
  readonly systemPrompt?: () => string | undefined;
}): void; // 挂载 DSH 压缩钩子与 /compact 斜杠命令
```

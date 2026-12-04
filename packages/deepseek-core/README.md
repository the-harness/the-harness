```ts
interface DeepSeekModelConfig {
  readonly id: string;
  readonly name?: string;
  readonly reasoning?: boolean | readonly string[];
  readonly defaultReasoning?: boolean | string;
  readonly supportsReasoningEffort?: boolean;
  readonly supportsToolCalls?: boolean;
  readonly inputModalities?: readonly Modality[];
  readonly outputModalities?: readonly Modality[];
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly systemPromptUpdate?: "in-history" | "leading-only";
  readonly toolUpdate?: "in-history" | "addition-only";
}

function toDeepSeekModelInfo(providerId: string, config: DeepSeekModelConfig): LlmModelInfo | undefined; // 完整配置才返回核心模型信息
function toDeepSeekModelConfigs(catalog: readonly unknown[], modelIds: readonly string[]): readonly DeepSeekModelConfig[]; // 只选择显式指定的模型 ID；各配置字段按需读取原始条目，校验和规则均在本包内
```

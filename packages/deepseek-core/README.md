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

function toDeepSeekModelInfo(providerId: string, config: DeepSeekModelConfig): LlmModelInfo | undefined; // returns core model info only when config is complete
function toDeepSeekModelConfigs(catalog: readonly unknown[], modelIds: readonly string[]): readonly DeepSeekModelConfig[]; // selects only explicitly specified model IDs; reads raw entries on demand with validation and rules self-contained in this package
```

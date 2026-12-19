```ts
const ModelSystemPromptUpdateField: FieldKey<LlmModelInfo, "in-history" | "leading-only">;

interface ProjectedSystemPrompt {
  readonly systemPrompt?: string;
  readonly messages: readonly Message[];
}

function projectSystemPrompt(
  messages: readonly Message[],
  inHistory: boolean,
): ProjectedSystemPrompt; // folds SystemMessage entries into leading systemPrompt and optional in-history updates
```

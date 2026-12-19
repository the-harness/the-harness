```ts
class ContextSizeService {
  sizeOf(message: Message): number; // prefers measured output token count, falling back to calibrated or prior estimation
  sizeOfTool(tool: ToolDeclaration): number; // estimates token count of a tool declaration for the current model
  contextSize(messages: readonly Message[]): number; // anchors on the latest valid provider usage and estimates trailing messages, falling back to folded calibrated estimation
}

// @harness/context-size/setups
const useContextSize: () => void; // records measured output/context token counts and reports wire turns to TokenEstimatorService (when provided) in the current EffectScope
```

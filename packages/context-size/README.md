```ts
class ContextSizeService {
  estimate(message: Message): number;
  sizeOf(message: Message): number; // prefers measured output token count, falling back to the cached estimate in this service instance
}

// @harness/context-size/setups
const useContextSize: () => void; // records measured output token counts for each model reply in the current EffectScope
```

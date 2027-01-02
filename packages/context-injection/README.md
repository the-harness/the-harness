```ts
interface ContextSourceOptions {
  readonly formatUpdate?: (next: Message, previous: Message) => Message | undefined; // custom update message; defaults to sending next directly
  readonly formatRemoval?: (previous: Message) => Message | undefined; // custom removal message; SystemMessage(sectionId) defaults to sending empty content, others omit by default
}

class ContextInjectionService {
  useSource(id: string, source: MaybeRefOrGetter<Message | undefined>, options?: ContextSourceOptions): void; // registers a context source in the current EffectScope; unregisters on dispose and falls back to any outer source with the same id
}

// @harness/context-injection/setups
const useContextInjectionSeedHook: () => void; // injects initial context sources before the first batch
const useContextInjectionUpdateHook: () => void; // appends update and removal messages before each prepareMessages
```

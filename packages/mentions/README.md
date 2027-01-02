```ts
// @harness/mentions
abstract class MentionBlock extends TextBlock {} // inherited text is sent to the model

// @harness/mentions/ui
interface MentionItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly icon?: string;
  readonly matchRanges?: readonly (readonly [number, number])[];
  createBlock(): MentionBlock;
}

interface MentionProvider {
  readonly id: string;
  readonly label: string;
  search(
    query: string,
    sessionId?: SessionId,
    signal?: AbortSignal,
  ): readonly MentionItem[] | Promise<readonly MentionItem[]>;
}

// Extensible interface: collects @-mention providers for the current session
interface UiMentionHooks {
  readonly collect: HookSlot<void, readonly MentionProvider[]>;
}

class UiMentionService {
  readonly hooks: UiMentionHooks;
  search(
    query: string,
    sessionId?: SessionId,
    signal?: AbortSignal,
  ): AsyncIterable<readonly MentionItem[]>;
}

const useMentions: () => void; // registers MentionPopup into ChatComposerPopupSlot
```

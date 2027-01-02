```ts
// Extensible: contextual rows rendered below the title in an empty conversation
const ChatEmptyContextSlot: UiSlot<{ readonly sessionId: SessionId }>;

const ChatEmptyState: Component<{
  readonly sessionId: SessionId;
}>;

const ChatWelcomeRow: Component<{
  readonly icon?: string;
  readonly label: string;
  readonly value: string;
  readonly title?: string;
}>;
```

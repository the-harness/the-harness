```ts
// @harness/session-mention
class SessionMentionBlock extends MentionBlock {
  readonly sessionId: SessionId;
  readonly label: string;
}

// @harness/session-mention/ui
const useSessionMentions: () => void; // registers session mention provider into UiMentionService and chip renderer into ChatInlineBlockSlot
```

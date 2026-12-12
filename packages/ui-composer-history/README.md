```ts
class UiComposerHistoryService {
  navigateOlder(caret: number): number | null; // Uses injected UiChatService draft as current position; returns new caret position or null to pass key to editor
  navigateNewer(caret: number): number | null;
}
```

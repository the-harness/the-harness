```ts
// Extensible interface: allows external modules to extend per-session UI initialization logic
export interface UiChatManagerHooks {
  readonly setupChat: HookSlot<{ readonly sessionId: SessionId }>;
}

class UiChatManagerService {
  readonly hooks: UiChatManagerHooks;
  scope(sessionId: SessionId): Scope;
  isRunning(sessionId?: SessionId): boolean;
  dispose(sessionId: SessionId): void;
}
```

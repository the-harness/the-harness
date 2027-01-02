```ts
// Extensible interface: allows external modules to extend per-session UI initialization logic
export interface UiChatManagerHooks {
  readonly setupChat: HookSlot<{ readonly sessionId: SessionId }>;
}

export interface UiChatManagerOptions {
  readonly warmHighWater?: number;
  readonly warmLowWater?: number;
  readonly idleTtlMs?: number;
  readonly sweepIntervalMs?: number;
}

class UiChatManagerService {
  constructor(options?: UiChatManagerOptions);
  readonly hooks: UiChatManagerHooks;
  scope(sessionId: SessionId): Scope; // chat UI child scope with transport/sync plus hook-registered services
  retain(sessionId: SessionId): () => void; // hold a lease on a session scope so idle LRU/TTL eviction skips it until released
  evict(): void; // sweep idle, unheld session scopes via high/low watermark LRU and idle TTL
  dispose(sessionId: SessionId): void;
}
```

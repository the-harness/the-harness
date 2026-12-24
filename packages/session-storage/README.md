```ts
interface SessionStorageEntry<T> {
  get(): Promise<T | undefined>;
  set(value: T): void;
  delete(): void;
}

interface SessionStorageHostEntry<T> {
  get(sessionId: SessionId): Promise<T | undefined>;
  set(sessionId: SessionId, value: T): void;
  delete(sessionId: SessionId): void;
}

class SessionStorageHost {
  use<T>(key: string, schema: z.ZodType<T>): SessionStorageHostEntry<T>;
  remove(sessionId: SessionId): void;
}

// Rows are keyed by session id and are not copied when a session is forked.
class SessionStorageService {
  readonly sessionId: SessionId;
  use<T>(key: string, schema: z.ZodType<T>): SessionStorageEntry<T>;
}

// @harness/session-storage/setups
const useSessionStorageRemoveHook: () => void; // Clean up session_storage records when a session is removed
```

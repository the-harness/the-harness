```ts
interface SessionStorageEntry<T> {
  get(): Promise<T | undefined>;
  set(value: T): void;
  delete(): void;
}

interface SessionStorageHostEntry<T> {
  get(sessionId: string): Promise<T | undefined>;
  set(sessionId: string, value: T): void;
  delete(sessionId: string): void;
}

class SessionStorageHost {
  use<T>(key: string, schema: z.ZodType<T>): SessionStorageHostEntry<T>;
  remove(sessionId: string): void;
}

class SessionStorageService {
  readonly sessionId: string;
  use<T>(key: string, schema: z.ZodType<T>): SessionStorageEntry<T>;
}

// @harness/session-storage/setups
const useSessionStorageRemoveHook: () => void; // Clean up session_storage records when a session is removed
```

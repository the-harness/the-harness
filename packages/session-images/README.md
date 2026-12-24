```ts
// @harness/session-images
interface SessionImageServiceOptions {
  readonly id?: string; // Explicit session ID override; defaults to CurrentScope.id
}

class SessionImageService {
  readonly sessionId: SessionId; // Session owning this image registry instance
  constructor(options?: SessionImageServiceOptions);
  add(imageId: string): void; // Record image ownership for this session in memory and SQLite
  recordMessage(message: Message, filter?: SessionImageService): void; // Index MediaBlock.fileId references in a message, optionally filtered by another registry
  redactMessage<T extends Message>(message: T): T; // Replace unauthorized MediaBlock.fileId blocks with unavailable TextBlock placeholders
  has(imageId: string): boolean; // Check whether an image belongs to this session
}

// @harness/session-images/setups
function useSessionImageHandlers(): void; // Mount session-scoped ImageRpcContract handlers and access guards on each session Scope
function useSessionImageSetupHook(): void; // Provide per-session SessionImageService, index Context messages, redact unauthorized MediaBlocks, and delete on session removal
```

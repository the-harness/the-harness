```ts
interface SentMessage {
  readonly answer: Promise<readonly ContentBlock[]>; // resolves with the last AssistantMessage content blocks of the run, or rejects on abort/error/close
}

class SessionCommunication {
  send(targetId: string, messages: readonly Message[], signal?: AbortSignal): Promise<SentMessage>; // delivers messages to target session pending queue and wakes idle targets unless all messages are supplementary
}

function useSessionCommunication(): void; // registers session-level delivery tracking and run-end settlement hooks
```

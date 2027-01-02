```ts
class SessionCommunication {
  send(targetId: string, messages: readonly Message[], signal?: AbortSignal): Promise<void>; // delivers messages to target session pending queue and wakes idle targets unless all messages are supplementary
}

// @harness/session-communication/ptc
const useSessionsPtcNamespace: () => void; // registers the Sessions PtcNamespace via @harness/ptc-namespaces
```

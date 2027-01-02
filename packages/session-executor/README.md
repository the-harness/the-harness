# @harness/session-executor

```ts
export class SessionExecutorService {
  readonly localOnly: boolean; // reactive, true while this session has no attached remote executors
  get(executorId: RemoteExecutorId): Scope | undefined; // ready client scope in this session
  attach(executorId: RemoteExecutorId): Promise<Scope>; // shares pending and active bindings by executor ID
  detach(executorId: RemoteExecutorId): void; // releases both ends of this binding, including pending setup
}

// @harness/session-executor/setups
export const useSessionWorkspaceTargets: (sessionId: SessionId) => void; // Binds CwdService, ExecutorTarget, and ExecutorTargets from the session's workspace
```

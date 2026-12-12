# @harness/executor-ssh

```ts
export interface SshExecutorOptions extends SshTransportClientOptions {
  readonly executorId: RemoteExecutorId;
}

export function createSshExecutor(options: SshExecutorOptions): ExecutorRegistration; // creates an ExecutorRegistration backed by a remote SSH process
```

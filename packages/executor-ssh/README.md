# @harness/executor-ssh

```ts
export interface SshExecutorOptions extends Omit<SshTransportClientOptions, "resolveBoot"> {
  readonly executorId: RemoteExecutorId;
  readonly resolveBoot?: SshTransportClientOptions["resolveBoot"];
}

export interface SshConfigHost {
  readonly alias: string;
  readonly hostName?: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFile?: string;
}

export function createSshExecutor(options: SshExecutorOptions): ExecutorRegistration; // creates an ExecutorRegistration backed by a remote SSH process
export function listSshConfigHosts(configPath?: string): Promise<SshConfigHost[]>; // reads non-wildcard host entries from ~/.ssh/config

// @harness/executor-ssh/setups
export function useSshExecutorHost(): void; // registers SSH executor persistence, ~/.ssh/config discovery, and RPC/StateSync host handlers
```

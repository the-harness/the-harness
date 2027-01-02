# @harness/executor-runtime

```ts
export interface ExecutorRuntimeOptions {
  readonly scopeId?: string;
  readonly services?: ServiceEntries;
  readonly setup?: () => void; // once per runtime
}

export interface ExecutorRuntime {
  readonly scope: Scope;
  readonly serverTransport: RootServerTransport;
  readonly transport: TransportClient;
  toRegistration(executorId: RemoteExecutorId): ExecutorRegistration;
  dispose(): void;
}

export function createExecutorRuntime(options?: ExecutorRuntimeOptions): Promise<ExecutorRuntime>; // creates an executor runtime that runs modules and exposes RootServerTransport

/** Extensible: W modules register shared and per-session services in setup. */
export interface ExecutorModule {
  setup?(): void; // once per loaded module
}

export function useExecutorSession(setup: () => void): void; // run in a child scope per active and future binding
```

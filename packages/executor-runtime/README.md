# @harness/executor-runtime

```ts
export interface ExecutorRuntimeOptions {
  readonly scopeId?: string;
  readonly services?: ServiceEntries;
  readonly setup?: () => void;
}

export interface ExecutorRuntime {
  readonly scope: Scope;
  readonly serverTransport: RootServerTransport;
  readonly transport: TransportClient;
  toRegistration(executorId: string): ExecutorRegistration;
  dispose(): void;
}

export function createExecutorRuntime(options?: ExecutorRuntimeOptions): Promise<ExecutorRuntime>; // creates an executor runtime that runs modules and exposes RootServerTransport

export const ExecutorModuleContract; // load

export interface ExecutorModule {
  setup?(): void;
}

export class ExecutorModuleService {
  load(descriptor: RemotePackageDescriptor): Promise<void>; // idempotently fetches and sets up a remote module (deduplicated by id@revision)
}

export function useExecutorModules(): void; // registers ExecutorModuleContract RPC handlers in the current Scope
```

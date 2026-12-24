# @harness/executor-stdio

```ts
export interface StdioExecutorOptions extends StdioTransportClientOptions {
  readonly executorId: RemoteExecutorId;
}

export function createStdioExecutor(options: StdioExecutorOptions): ExecutorRegistration; // creates an ExecutorRegistration backed by a stdio child process

export type StdioExecutorServerOptions = Omit<StdioTransportServerOptions, "serverTransport">;

export class StdioExecutorServerService {
  readonly reverseClient: TransportClient;
  constructor(options?: StdioExecutorServerOptions);
}

export type ServeExecutorStdioOptions = ExecutorRuntimeOptions & StdioExecutorServerOptions;

export function serveExecutorStdio(options?: ServeExecutorStdioOptions): Promise<ExecutorRuntime>; // starts the executor runtime and serves it over stdio
```

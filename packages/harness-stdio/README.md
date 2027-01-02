# @harness/harness-stdio

```ts
export interface StdioHarnessOptions extends StdioTransportClientOptions {
  readonly meta: HarnessMetadata;
}

export class StdioHarnessService {
  readonly meta: HarnessMetadata;
  constructor(options: StdioHarnessOptions);
  resolveRuntime(): Promise<TransportClient>;
  onDisconnect(listener: (error?: string) => void): () => void;
  toRegistration(): HarnessRegistration;
  dispose(): void; // Permanently retires this service and its resolved runtime.
}

export interface StdioRuntimeOptions {
  readonly input?: Readable;
  readonly output?: Writable;
  readonly onClose?: () => void; // recycles runtime when stdio connection closes
}

export function serveStdioRuntime(
  serverTransport: RootServerTransport,
  options?: StdioRuntimeOptions,
): () => void;
```

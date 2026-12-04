# @harness/harness-stdio

```ts
export interface StdioHarnessOptions {
  readonly meta: HarnessMetadata;
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly reverseServerTransport?: RootServerTransport;
}

export class StdioHarnessService {
  readonly meta: HarnessMetadata;
  constructor(options: StdioHarnessOptions);
  resolveRuntime(): Promise<RootServerTransport>;
  toRegistration(): HarnessRegistration;
  dispose(): void; // Permanently retires this service and its resolved runtime.
}

export interface StdioRuntimeOptions {
  readonly input?: Readable;
  readonly output?: Writable;
  readonly onReverseTransport?: (transport: Transport) => void;
}

export function serveStdioRuntime(
  serverTransport: RootServerTransport,
  input?: Readable,
  output?: Writable,
  options?: Omit<StdioRuntimeOptions, "input" | "output">,
): () => void;
```

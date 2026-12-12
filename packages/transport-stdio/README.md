`@harness/transport-stdio/client`

```ts
export interface StdioTransportClientOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly reverseServerTransport?: ServerTransport; // Explicitly provide reverse-call handlers
}

export class StdioTransportClient extends TransportClient {
  constructor(options: StdioTransportClientOptions);
  connect(): Promise<void>; // Spawn child process and wait for HTTP/2 handshake over stdio
  onDisconnect(listener: (error?: string) => void): () => void;
  dispose(): void;
}
```

`@harness/transport-stdio/server`

```ts
export interface StdioTransportServerOptions {
  readonly serverTransport?: ServerTransport; // Injected from current DI Scope if omitted
  readonly input?: Readable;
  readonly output?: Writable;
  readonly onClose?: () => void;
}

export class StdioTransportServer {
  readonly reverseClient: TransportClient; // Lazy TransportClient for reverse calls back to Host
  constructor(options?: StdioTransportServerOptions);
  dispose(): void; // Close stdio HTTP/2 server and reverse connection (auto-disposed with DI Scope)
}
```

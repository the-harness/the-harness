`@harness/transport-web/client`

```ts
export type WebTransportConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

export class WebTransportConnection {
  get endpoint(): string; // WebSocket gateway URL (propagates ?share=<shareId> on /s/<shareId> paths)
  readonly status: ComputedRef<WebTransportConnectionStatus>; // Gateway connection status
  readonly readyPayload: ComputedRef<Readonly<Record<string, unknown>> | undefined>; // Raw server ready frame payload (cleared on disconnect)
  readonly retryAttempt: ComputedRef<number>; // Current reconnect attempt count
  readonly nextRetryAt: ComputedRef<number | undefined>; // Next auto-reconnect timestamp (ms)
  readonly lastError: ComputedRef<string | undefined>; // Reason for most recent disconnect
  readonly isOffline: ComputedRef<boolean>; // Whether browser is offline
  connect(): Promise<void>; // Open or reuse WebSocket
  reconnectNow(): Promise<void>; // Skip backoff wait and reconnect immediately
  get roundTripTimeMs(): number | undefined;
  setHarnessId(harnessId: string | undefined): void;
  getHarnessId(): string | undefined;
}

export class WebTransportClient extends TransportClient {
  static forHarness(harnessId: string): Descriptor<TransportClient>; // Return WebTransportClient descriptor bound to harnessId for child Scope provide
  constructor(scopePath?: readonly string[], harnessId?: string);
}
```

`@harness/transport-web/server`

```ts
export interface WebTransportPeer {
  readonly peerId: string;
}

export interface WebTransportServerOptions<TPeer extends WebTransportPeer = WebTransportPeer> {
  readonly httpServer?: HttpServer;
  readonly path?: string;
  readonly authenticate?: (req: IncomingMessage) => Promise<TPeer | undefined> | TPeer | undefined;
  readonly resolveServerTransport?: (context: WebTransportServerContext<TPeer>) => Promise<ServerTransport> | ServerTransport;
  readonly handleCall?: (context: WebTransportCallContext<TPeer>) => Promise<TransportPayload | void>;
  readonly handleStream?: (context: WebTransportStreamContext<TPeer>) => AsyncIterable<string | Uint8Array>;
  readonly onReadyPayload?: (peer: TPeer) => Record<string, unknown>;
  readonly onConnection?: (peer: TPeer, close: (code?: number, reason?: string) => void) => (() => void) | void; // Per-WebSocket lifecycle hook with active close callback
}

export class WebTransportServer<TPeer extends WebTransportPeer = WebTransportPeer> {
  constructor(options: WebTransportServerOptions<TPeer>);
  readonly handleRequest: (req: IncomingMessage, res: ServerResponse) => boolean;
  readonly handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  closeConnections(): void;
  dispose(): void;
}
```

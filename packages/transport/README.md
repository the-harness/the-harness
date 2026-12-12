```ts
type TransportPayload = string | Uint8Array | ReadableStream<Uint8Array>;

interface TransportCallOptions {
  readonly scope?: readonly string[];
  readonly body?: TransportPayload;
  readonly input?: string;
  readonly signal?: AbortSignal;
}

// Extensible interface: subclass TransportClient to integrate an underlying transport (HTTP/WS/Memory/Stdio)
abstract class TransportClient {
  static childScope(scopeId: string): Descriptor<TransportClient>; // Inject parent TransportClient from current DI Scope and derive child scope descriptor
  readonly optimisticWindowMs: ComputedRef<number>; // Optimistic display window scaled by connection RTT, 200–2000 ms
  childScope(scopeId: string): Descriptor<TransportClient>; // Return TransportClient descriptor with appended scopeId for child Scope provide
  abstract call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void>;
  abstract stream(route: string, options?: TransportCallOptions): AsyncIterable<string | Uint8Array>;
}

class ServerTransport {
  useCall(route: string, handler: CallHandler): void; // Register call handler in current EffectScope
  useStream(route: string, handler: StreamHandler): void; // Register stream handler in current EffectScope
  childScope(id: string): Descriptor<ServerTransport>; // Return derived-scope server router descriptor for child Scope provide
}

class RootServerTransport extends ServerTransport {}
```

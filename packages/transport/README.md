```ts
type TransportPayload = string | Uint8Array | ReadableStream<Uint8Array>;

class TransportDisconnectedError extends Error {} // Recoverable transport-level disconnection error

// Extensible interface: per-request metadata container extended via TransportMeta.defineField()
class TransportMeta extends ExtensibleFields {}

interface TransportResource {
  readonly body: string | Uint8Array;
  readonly contentType: string;
  readonly etag?: string;
  readonly immutable?: boolean;
}

interface TransportCallOptions {
  readonly scope?: readonly string[];
  readonly body?: TransportPayload;
  readonly input?: string;
  readonly signal?: AbortSignal;
  readonly meta?: TransportMeta;
}

type CallHandler = (
  body: TransportPayload | undefined,
  signal: AbortSignal,
  input: string | undefined,
  meta: TransportMeta,
) => Promise<TransportPayload | void> | TransportPayload | void;

type StreamHandler = (
  body: TransportPayload | undefined,
  signal: AbortSignal,
  input: string | undefined,
  meta: TransportMeta,
) => AsyncIterable<string | Uint8Array>;

type ResourceHandler = (
  input: string | undefined,
  signal: AbortSignal,
  meta: TransportMeta,
) => Promise<TransportResource | undefined> | TransportResource | undefined;

interface TransportRequest {
  readonly transport: ServerTransport; // Target ServerTransport instance owning the dispatched route
  readonly route: string;
  readonly meta: TransportMeta;
  readonly signal: AbortSignal;
}

// Extensible interface: subclass TransportClient to integrate an underlying transport (HTTP/WS/Memory/Stdio)
abstract class TransportClient {
  static childScope(scopeId: string): Descriptor<TransportClient>; // Inject parent TransportClient from current DI Scope and derive child scope descriptor
  readonly optimisticWindowMs: ComputedRef<number>; // Optimistic display window scaled by connection RTT, 200–2000 ms
  childScope(scopeId: string): Descriptor<TransportClient>; // Return TransportClient descriptor with appended scopeId for child Scope provide
  abstract call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void>;
  abstract stream(route: string, options?: TransportCallOptions): AsyncIterable<string | Uint8Array>;
  resource(route: string, options?: Pick<TransportCallOptions, "scope" | "input" | "signal" | "meta">): Promise<TransportResource | undefined>; // Fetch read-only resource by route; returns undefined on 404
  resourceUrl(route: string, options?: Pick<TransportCallOptions, "scope" | "input">): string | undefined; // Derive browser-fetchable HTTP GET URL when supported by the underlying transport
}

class ServerTransport {
  readonly hooks: {
    readonly dispatch: HookSlot<TransportRequest, Promise<void>>; // Middleware chain from root/ancestors to target covering full call or stream iteration
  };
  hasCall(route: string): boolean; // Whether a live call/resource route is registered on this instance
  hasStream(route: string): boolean; // Whether a live stream route is registered on this instance
  useCall(route: string, handler: CallHandler): void; // Register call handler in current EffectScope (rejects duplicate route registered in useStream)
  useStream(route: string, handler: StreamHandler): void; // Register stream handler in current EffectScope (rejects duplicate route registered in useCall)
  useResource(route: string, handler: ResourceHandler): void; // Register read-only GET-safe resource handler in current EffectScope
  childScope(id: string): Descriptor<ServerTransport>; // Return derived-scope server router descriptor for child Scope provide
}

class RootServerTransport extends ServerTransport {}
```

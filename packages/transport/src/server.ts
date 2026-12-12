import { createDescriptor, type Descriptor } from "@harness/di";
import { getCurrentScope, onScopeDispose } from "reactivity";
import type { TransportCallOptions, TransportPayload } from "./transport.ts";

export type CallHandler = (
  body: TransportPayload | undefined,
  signal: AbortSignal,
  input?: string,
) => Promise<TransportPayload | void> | TransportPayload | void;

export type StreamHandler = (
  body: TransportPayload | undefined,
  signal: AbortSignal,
  input?: string,
) => AsyncIterable<string | Uint8Array>;

const DISPATCH_CALL = Symbol.for("harness.transport.dispatchCall");
const DISPATCH_STREAM = Symbol.for("harness.transport.dispatchStream");

export function isServerTransport(value: unknown): value is ServerTransport {
  return typeof value === "object" && value !== null && DISPATCH_CALL in value;
}

export function dispatchServerCall(
  server: ServerTransport,
  route: string,
  options: TransportCallOptions = {},
): Promise<TransportPayload | void> {
  const signal = options.signal ?? new AbortController().signal;
  return server[DISPATCH_CALL](route, options, signal);
}

export function dispatchServerStream(
  server: ServerTransport,
  route: string,
  options: TransportCallOptions = {},
): AsyncIterable<string | Uint8Array> {
  const signal = options.signal ?? new AbortController().signal;
  return server[DISPATCH_STREAM](route, options, signal);
}

export class ServerTransport {
  private readonly callHandlers = new Map<string, CallHandler>();
  private readonly streamHandlers = new Map<string, StreamHandler>();
  private readonly children = new Map<string, ServerTransport>();
  private readonly activeControllers = new Set<AbortController>();
  private readonly onDisposeCallback: ((self: ServerTransport) => void) | undefined;
  private disposed = false;

  constructor(onDisposeCallback?: (self: ServerTransport) => void) {
    this.onDisposeCallback = onDisposeCallback;
    if (getCurrentScope()) {
      onScopeDispose(() => this.dispose());
    }
  }

  useCall(route: string, handler: CallHandler): void {
    this.callHandlers.set(route, handler);
    onScopeDispose(() => {
      if (this.callHandlers.get(route) === handler) {
        this.callHandlers.delete(route);
      }
    });
  }

  useStream(route: string, handler: StreamHandler): void {
    this.streamHandlers.set(route, handler);
    onScopeDispose(() => {
      if (this.streamHandlers.get(route) === handler) {
        this.streamHandlers.delete(route);
      }
    });
  }

  childScope(id: string): Descriptor<ServerTransport> {
    return createDescriptor(ChildServerTransport, this.children, id);
  }

  [DISPATCH_CALL](
    route: string,
    options: TransportCallOptions,
    signal: AbortSignal,
  ): Promise<TransportPayload | void> {
    return this.resolveScope(options.scope ?? []).dispatchCall(
      route,
      options.body,
      signal,
      options.input,
    );
  }

  [DISPATCH_STREAM](
    route: string,
    options: TransportCallOptions,
    signal: AbortSignal,
  ): AsyncIterable<string | Uint8Array> {
    return this.resolveScope(options.scope ?? []).dispatchStream(
      route,
      options.body,
      signal,
      options.input,
    );
  }

  private resolveScope(scope: readonly string[]): ServerTransport {
    let current: ServerTransport = this;
    for (const segment of scope) {
      const next = current.children.get(segment);
      if (!next || next.disposed) {
        throw new Error(`Scope not found: ${scope.join("/")}`);
      }
      current = next;
    }
    return current;
  }

  private async dispatchCall(
    route: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
    input?: string,
  ): Promise<TransportPayload | void> {
    const handler = this.callHandlers.get(route);
    if (!handler) {
      throw new Error(`Unknown call route: ${route}`);
    }
    const ac = new AbortController();
    const onAbort = () => ac.abort(signal.reason);
    if (signal.aborted) {
      ac.abort(signal.reason);
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    this.activeControllers.add(ac);
    const finish = () => {
      signal.removeEventListener("abort", onAbort);
      this.activeControllers.delete(ac);
    };
    let streaming = false;
    try {
      const result = await handler(body, ac.signal, input);
      if (!(result instanceof ReadableStream)) return result;

      const { writable, readable } = new TransformStream<Uint8Array>();
      const delivery = result.pipeTo(writable, { signal: ac.signal });
      streaming = true;
      void delivery.then(finish, finish);
      return readable;
    } finally {
      if (!streaming) finish();
    }
  }

  private async *dispatchStream(
    route: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
    input?: string,
  ): AsyncIterable<string | Uint8Array> {
    const handler = this.streamHandlers.get(route);
    if (!handler) {
      throw new Error(`Unknown stream route: ${route}`);
    }
    const ac = new AbortController();
    const onAbort = () => ac.abort(signal.reason);
    if (signal.aborted) {
      ac.abort(signal.reason);
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    this.activeControllers.add(ac);
    try {
      yield* handler(body, ac.signal, input);
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.activeControllers.delete(ac);
    }
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const ac of this.activeControllers) {
      ac.abort(new Error("ServerTransport scope disposed"));
    }
    this.activeControllers.clear();
    this.callHandlers.clear();
    this.streamHandlers.clear();
    for (const child of this.children.values()) {
      child.dispose();
    }
    this.children.clear();
    this.onDisposeCallback?.(this);
  }
}

// A class rather than a factory, so DI accepts it as a ServerTransport implementation.
class ChildServerTransport extends ServerTransport {
  constructor(siblings: Map<string, ServerTransport>, id: string) {
    super((self) => {
      if (siblings.get(id) === self) siblings.delete(id);
    });
    siblings.set(id, this);
  }
}

export class RootServerTransport extends ServerTransport {}

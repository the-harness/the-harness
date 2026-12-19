import { createDescriptor, type Descriptor } from "@harness/di";
import { getCurrentScope, onScopeDispose } from "reactivity";
import {
  encodeResourceRoute,
  encodeTransportResource,
  RESOURCE_ROUTE_PREFIX,
  type TransportResource,
} from "./resource.ts";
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

export type ResourceHandler = (
  input: string | undefined,
  signal: AbortSignal,
) => Promise<TransportResource | undefined> | TransportResource | undefined;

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

type Registration<T> = { handler: T; controller: AbortController };

export class ServerTransport {
  private readonly callHandlers = new Map<string, Registration<CallHandler>>();
  private readonly streamHandlers = new Map<string, Registration<StreamHandler>>();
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
    if (route.startsWith(RESOURCE_ROUTE_PREFIX)) {
      throw new Error(`Call route must not start with "${RESOURCE_ROUTE_PREFIX}"; use useResource()`);
    }
    this.register(this.callHandlers, route, handler);
  }

  useStream(route: string, handler: StreamHandler): void {
    this.register(this.streamHandlers, route, handler);
  }

  useResource(route: string, handler: ResourceHandler): void {
    this.register(this.callHandlers, encodeResourceRoute(route), async (_body, signal, input) => {
      const resource = await handler(input, signal);
      return resource ? encodeTransportResource(resource) : undefined;
    });
  }

  private register<T>(
    registrations: Map<string, Registration<T>>,
    route: string,
    handler: T,
  ): void {
    if (this.disposed) throw new Error("ServerTransport is disposed");
    if (!getCurrentScope()?.active) {
      throw new Error("ServerTransport routes require an active EffectScope");
    }
    const previous = registrations.get(route);
    const registration = { handler, controller: new AbortController() };
    registrations.set(route, registration);
    onScopeDispose(() => {
      if (registrations.get(route) === registration) registrations.delete(route);
      registration.controller.abort(new Error("ServerTransport route retired"));
    });
    previous?.controller.abort(new Error("ServerTransport route retired"));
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
    const registration = this.callHandlers.get(route);
    if (!registration) {
      throw new Error(`Unknown call route: ${route}`);
    }
    const ac = new AbortController();
    const combinedSignal = AbortSignal.any([signal, registration.controller.signal]);
    const onAbort = () => ac.abort(combinedSignal.reason);
    if (combinedSignal.aborted) onAbort();
    else combinedSignal.addEventListener("abort", onAbort, { once: true });
    this.activeControllers.add(ac);
    const finish = () => {
      combinedSignal.removeEventListener("abort", onAbort);
      this.activeControllers.delete(ac);
    };
    let streaming = false;
    try {
      ac.signal.throwIfAborted();
      const result = await registration.handler(body, ac.signal, input);
      ac.signal.throwIfAborted();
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
    const registration = this.streamHandlers.get(route);
    if (!registration) {
      throw new Error(`Unknown stream route: ${route}`);
    }
    const ac = new AbortController();
    const combinedSignal = AbortSignal.any([signal, registration.controller.signal]);
    const onAbort = () => ac.abort(combinedSignal.reason);
    if (combinedSignal.aborted) onAbort();
    else combinedSignal.addEventListener("abort", onAbort, { once: true });
    this.activeControllers.add(ac);
    try {
      ac.signal.throwIfAborted();
      for await (const chunk of registration.handler(body, ac.signal, input)) {
        ac.signal.throwIfAborted();
        yield chunk;
        ac.signal.throwIfAborted();
      }
      ac.signal.throwIfAborted();
    } finally {
      combinedSignal.removeEventListener("abort", onAbort);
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

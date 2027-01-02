import { createDescriptor, type Descriptor } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { getCurrentScope, onScopeDispose } from "reactivity";
import {
  encodeResourceRoute,
  encodeTransportResource,
  RESOURCE_ROUTE_PREFIX,
  type TransportResource,
} from "./resource.ts";
import {
  TransportDisconnectedError,
  TransportMeta,
  type TransportCallOptions,
  type TransportPayload,
} from "./transport.ts";

export type CallHandler = (
  body: TransportPayload | undefined,
  signal: AbortSignal,
  input: string | undefined,
  meta: TransportMeta,
) => Promise<TransportPayload | void> | TransportPayload | void;

export type StreamHandler = (
  body: TransportPayload | undefined,
  signal: AbortSignal,
  input: string | undefined,
  meta: TransportMeta,
) => AsyncIterable<string | Uint8Array>;

export type ResourceHandler = (
  input: string | undefined,
  signal: AbortSignal,
  meta: TransportMeta,
) => Promise<TransportResource | undefined> | TransportResource | undefined;

export interface TransportRequest {
  readonly transport: ServerTransport;
  readonly route: string;
  readonly meta: TransportMeta;
  readonly signal: AbortSignal;
}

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

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  isClosed: () => boolean,
): Promise<T> {
  if (isClosed()) return Promise.resolve({ done: true, value: undefined } as unknown as T);
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      if (isClosed()) {
        resolve({ done: true, value: undefined } as unknown as T);
      } else {
        reject(signal.reason);
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export class ServerTransport {
  readonly hooks: {
    readonly dispatch: HookSlot<TransportRequest, Promise<void>>;
  } = {
    dispatch: new HookSlot<TransportRequest, Promise<void>>(),
  };

  private readonly callHandlers = new Map<string, Registration<CallHandler>>();
  private readonly streamHandlers = new Map<string, Registration<StreamHandler>>();
  private readonly children = new Map<string, ServerTransport>();
  private readonly activeControllers = new Set<AbortController>();
  private readonly onDisposeCallback: ((self: ServerTransport) => void) | undefined;
  private readonly parent: ServerTransport | undefined;
  private disposed = false;

  private static runDispatchHooks(
    chain: readonly ServerTransport[],
    index: number,
    request: TransportRequest,
    terminal: (req: TransportRequest) => Promise<void>,
  ): Promise<void> {
    const current = chain[index];
    if (!current) return terminal(request);
    return current.hooks.dispatch.run(request, (nextReq) =>
      ServerTransport.runDispatchHooks(chain, index + 1, nextReq, terminal),
    );
  }

  constructor(
    onDisposeCallback?: (self: ServerTransport) => void,
    parent?: ServerTransport,
    bindCurrentScope = true,
  ) {
    this.onDisposeCallback = onDisposeCallback;
    this.parent = parent;
    if (bindCurrentScope && getCurrentScope()) {
      onScopeDispose(() => this.dispose());
    }
  }

  hasCall(route: string): boolean {
    return !this.disposed && this.callHandlers.has(route);
  }

  hasStream(route: string): boolean {
    return !this.disposed && this.streamHandlers.has(route);
  }

  useCall(route: string, handler: CallHandler): void {
    if (route.startsWith(RESOURCE_ROUTE_PREFIX)) {
      throw new Error(`Call route must not start with "${RESOURCE_ROUTE_PREFIX}"; use useResource()`);
    }
    this.register(this.callHandlers, this.streamHandlers, route, handler);
  }

  useStream(route: string, handler: StreamHandler): void {
    if (route.startsWith(RESOURCE_ROUTE_PREFIX)) {
      throw new Error(`Stream route must not start with "${RESOURCE_ROUTE_PREFIX}"; use useResource()`);
    }
    this.register(this.streamHandlers, this.callHandlers, route, handler);
  }

  useResource(route: string, handler: ResourceHandler): void {
    this.register(
      this.callHandlers,
      this.streamHandlers,
      encodeResourceRoute(route),
      async (_body, signal, input, meta) => {
        const resource = await handler(input, signal, meta);
        return resource ? encodeTransportResource(resource) : undefined;
      },
    );
  }

  private register<T>(
    registrations: Map<string, Registration<T>>,
    conflictingRegistrations: Map<string, Registration<any>>,
    route: string,
    handler: T,
  ): void {
    if (this.disposed) throw new Error("ServerTransport is disposed");
    if (!getCurrentScope()?.active) {
      throw new Error("ServerTransport routes require an active EffectScope");
    }
    if (conflictingRegistrations.has(route)) {
      throw new Error(`Route "${route}" is already registered on this ServerTransport`);
    }
    const previous = registrations.get(route);
    const registration = { handler, controller: new AbortController() };
    registrations.set(route, registration);
    onScopeDispose(() => {
      if (registrations.get(route) === registration) registrations.delete(route);
      registration.controller.abort(new TransportDisconnectedError("ServerTransport route retired"));
    });
    previous?.controller.abort(new TransportDisconnectedError("ServerTransport route retired"));
  }

  childScope(id: string): Descriptor<ServerTransport> {
    return createDescriptor(ChildServerTransport, this, this.children, id);
  }

  [DISPATCH_CALL](
    route: string,
    options: TransportCallOptions,
    signal: AbortSignal,
  ): Promise<TransportPayload | void> {
    return this.executeCall(
      options.scope ?? [],
      route,
      options.body,
      signal,
      options.input,
      options.meta ?? new TransportMeta(),
    );
  }

  [DISPATCH_STREAM](
    route: string,
    options: TransportCallOptions,
    signal: AbortSignal,
  ): AsyncIterable<string | Uint8Array> {
    return this.executeStream(
      options.scope ?? [],
      route,
      options.body,
      signal,
      options.input,
      options.meta ?? new TransportMeta(),
    );
  }

  private resolveDispatchChain(scope: readonly string[]): {
    readonly chain: readonly ServerTransport[];
    readonly target: ServerTransport | undefined;
  } {
    const ancestors: ServerTransport[] = [];
    for (let ancestor = this.parent; ancestor !== undefined; ancestor = ancestor.parent) {
      ancestors.push(ancestor);
    }
    ancestors.reverse();
    const chain: ServerTransport[] = [...ancestors, this];
    let current: ServerTransport = this;
    for (const segment of scope) {
      const next = current.children.get(segment);
      if (!next || next.disposed) {
        return { chain, target: undefined };
      }
      chain.push(next);
      current = next;
    }
    return { chain, target: current };
  }

  private async executeCall(
    scope: readonly string[],
    route: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
    input: string | undefined,
    meta: TransportMeta,
  ): Promise<TransportPayload | void> {
    const { chain, target } = this.resolveDispatchChain(scope);
    const registration = target?.callHandlers.get(route);

    const ac = new AbortController();
    const combinedSignal = registration
      ? AbortSignal.any([signal, registration.controller.signal])
      : signal;
    const onAbort = () => ac.abort(combinedSignal.reason);
    if (combinedSignal.aborted) onAbort();
    else combinedSignal.addEventListener("abort", onAbort, { once: true });
    const ownerTransport = target ?? this;
    ownerTransport.activeControllers.add(ac);
    const finish = () => {
      combinedSignal.removeEventListener("abort", onAbort);
      ownerTransport.activeControllers.delete(ac);
    };

    let streaming = false;
    let output: TransportPayload | void = undefined;
    try {
      const initialRequest: TransportRequest = {
        transport: target ?? new UnmatchedServerTransport(),
        route,
        meta,
        signal: ac.signal,
      };
      await ServerTransport.runDispatchHooks(chain, 0, initialRequest, async (finalReq) => {
        if (!target) {
          throw new Error(`Scope not found: ${scope.join("/")}`);
        }
        const activeRegistration =
          finalReq.route === route ? registration : target.callHandlers.get(finalReq.route);
        if (!activeRegistration) {
          throw new Error(`Unknown call route: ${finalReq.route}`);
        }
        const execSignal =
          finalReq.signal === ac.signal
            ? ac.signal
            : AbortSignal.any([ac.signal, finalReq.signal]);
        execSignal.throwIfAborted();
        const result = await activeRegistration.handler(body, execSignal, input, finalReq.meta);
        execSignal.throwIfAborted();
        if (!(result instanceof ReadableStream)) {
          output = result;
          return;
        }
        const { writable, readable } = new TransformStream<Uint8Array>();
        const delivery = result.pipeTo(writable, { signal: execSignal });
        streaming = true;
        void delivery.then(finish, finish);
        output = readable;
      });
      return output;
    } finally {
      if (!streaming) finish();
    }
  }

  private async *executeStream(
    scope: readonly string[],
    route: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
    input: string | undefined,
    meta: TransportMeta,
  ): AsyncIterable<string | Uint8Array> {
    const { chain, target } = this.resolveDispatchChain(scope);
    const registration = target?.streamHandlers.get(route);

    const ac = new AbortController();
    const combinedSignal = registration
      ? AbortSignal.any([signal, registration.controller.signal])
      : signal;
    const onAbort = () => ac.abort(combinedSignal.reason);
    if (combinedSignal.aborted) onAbort();
    else combinedSignal.addEventListener("abort", onAbort, { once: true });
    const ownerTransport = target ?? this;
    ownerTransport.activeControllers.add(ac);

    const queue: Array<string | Uint8Array> = [];
    let finished = false;
    let failure: unknown;
    let hasFailure = false;
    let consumerClosed = false;
    let wakeConsumer: (() => void) | undefined;
    let resumeProducer: (() => void) | undefined;

    const notifyConsumer = () => {
      const fn = wakeConsumer;
      wakeConsumer = undefined;
      fn?.();
    };
    const notifyProducer = () => {
      const fn = resumeProducer;
      resumeProducer = undefined;
      fn?.();
    };
    const onAcAbort = () => {
      notifyConsumer();
      notifyProducer();
    };
    if (!ac.signal.aborted) {
      ac.signal.addEventListener("abort", onAcAbort, { once: true });
    }

    const initialRequest: TransportRequest = {
      transport: target ?? new UnmatchedServerTransport(),
      route,
      meta,
      signal: ac.signal,
    };

    const runPromise = ServerTransport.runDispatchHooks(chain, 0, initialRequest, async (finalReq) => {
      if (!target) {
        throw new Error(`Scope not found: ${scope.join("/")}`);
      }
      const activeRegistration =
        finalReq.route === route ? registration : target.streamHandlers.get(finalReq.route);
      if (!activeRegistration) {
        throw new Error(`Unknown stream route: ${finalReq.route}`);
      }
      const execSignal =
        finalReq.signal === ac.signal
          ? ac.signal
          : AbortSignal.any([ac.signal, finalReq.signal]);
      const onExecAbort = () => {
        notifyConsumer();
        notifyProducer();
      };
      if (execSignal !== ac.signal && !execSignal.aborted) {
        execSignal.addEventListener("abort", onExecAbort, { once: true });
      }

      let iterator: AsyncIterator<string | Uint8Array> | undefined;
      try {
        execSignal.throwIfAborted();
        iterator = activeRegistration
          .handler(body, execSignal, input, finalReq.meta)
          [Symbol.asyncIterator]();

        while (!consumerClosed) {
          execSignal.throwIfAborted();
          const nextChunk = iterator.next();
          nextChunk.catch(() => {});
          const step = await raceWithSignal(nextChunk, execSignal, () => consumerClosed);
          if (consumerClosed) break;
          execSignal.throwIfAborted();
          if (step.done) break;

          queue.push(step.value);
          notifyConsumer();

          if (!consumerClosed && queue.length > 0) {
            await new Promise<void>((resolve) => {
              resumeProducer = resolve;
              if (consumerClosed || execSignal.aborted || queue.length === 0) {
                resumeProducer = undefined;
                resolve();
              }
            });
          }
        }
        if (!consumerClosed) {
          execSignal.throwIfAborted();
        }
      } finally {
        if (execSignal !== ac.signal) {
          execSignal.removeEventListener("abort", onExecAbort);
        }
        if (iterator?.return) {
          if (consumerClosed || execSignal.aborted) {
            void Promise.resolve(iterator.return()).catch(() => {});
          } else {
            await iterator.return();
          }
        }
      }
    });

    runPromise.then(
      () => {
        finished = true;
        notifyConsumer();
      },
      (err) => {
        hasFailure = true;
        failure = err;
        finished = true;
        notifyConsumer();
      },
    );

    let needsProducerResume = false;
    try {
      while (true) {
        if (needsProducerResume) {
          needsProducerResume = false;
          if (queue.length === 0) notifyProducer();
        }
        if (queue.length > 0) {
          const chunk = queue.shift()!;
          if (!consumerClosed) ac.signal.throwIfAborted();
          needsProducerResume = true;
          yield chunk;
          if (!consumerClosed) ac.signal.throwIfAborted();
          continue;
        }
        if (hasFailure) {
          throw failure;
        }
        if (finished) {
          ac.signal.throwIfAborted();
          return;
        }
        ac.signal.throwIfAborted();
        await new Promise<void>((resolve) => {
          wakeConsumer = resolve;
          if (queue.length > 0 || finished || ac.signal.aborted) {
            wakeConsumer = undefined;
            resolve();
          }
        });
      }
    } finally {
      consumerClosed = true;
      if (!ac.signal.aborted) {
        ac.abort(new DOMException("Stream closed", "AbortError"));
      }
      notifyProducer();
      await runPromise.catch(() => {});
      ac.signal.removeEventListener("abort", onAcAbort);
      combinedSignal.removeEventListener("abort", onAbort);
      ownerTransport.activeControllers.delete(ac);
    }
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const ac of this.activeControllers) {
      ac.abort(new TransportDisconnectedError("ServerTransport scope disposed"));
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

class UnmatchedServerTransport extends ServerTransport {
  constructor() {
    super(undefined, undefined, false);
  }
}

// A class rather than a factory, so DI accepts it as a ServerTransport implementation.
class ChildServerTransport extends ServerTransport {
  constructor(parent: ServerTransport, siblings: Map<string, ServerTransport>, id: string) {
    super(
      (self) => {
        if (siblings.get(id) === self) siblings.delete(id);
      },
      parent,
    );
    siblings.set(id, this);
  }
}

export class RootServerTransport extends ServerTransport {}

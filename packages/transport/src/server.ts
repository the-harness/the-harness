import { createDescriptor, type Descriptor } from "@harness/di";
import { getCurrentScope, onScopeDispose } from "reactivity";
import type { TransportPayload } from "./transport.ts";

export type CallHandler = (
  body: TransportPayload | undefined,
  signal: AbortSignal,
  path: string,
) => Promise<TransportPayload | void> | TransportPayload | void;

export type StreamHandler = (
  body: TransportPayload | undefined,
  signal: AbortSignal,
  path: string,
) => AsyncIterable<string | Uint8Array>;

export function extractScopedPath(
  scope: readonly string[],
  rawPath: string,
): { readonly scope: readonly string[]; readonly path: string } {
  let current = rawPath;
  const segments = [...scope];
  while (current.startsWith("/@scope/")) {
    const rest = current.slice("/@scope/".length);
    const slash = rest.indexOf("/");
    if (slash === -1) {
      segments.push(decodeURIComponent(rest));
      current = "/";
      break;
    }
    segments.push(decodeURIComponent(rest.slice(0, slash)));
    current = rest.slice(slash);
  }
  return { scope: segments, path: current };
}

function stripQuery(path: string): string {
  const q = path.indexOf("?");
  return q === -1 ? path : path.slice(0, q);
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

  useCall(path: string, handler: CallHandler): void {
    this.callHandlers.set(path, handler);
    if (getCurrentScope()) {
      onScopeDispose(() => {
        if (this.callHandlers.get(path) === handler) {
          this.callHandlers.delete(path);
        }
      });
    }
  }

  useStream(path: string, handler: StreamHandler): void {
    this.streamHandlers.set(path, handler);
    if (getCurrentScope()) {
      onScopeDispose(() => {
        if (this.streamHandlers.get(path) === handler) {
          this.streamHandlers.delete(path);
        }
      });
    }
  }

  childScope(id: string): Descriptor<ServerTransport> {
    return createDescriptor(ChildServerTransport, this.children, id);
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
    path: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): Promise<TransportPayload | void> {
    const handler = this.callHandlers.get(stripQuery(path));
    if (!handler) {
      throw new Error(`Unknown call path: ${path}`);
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
      return await handler(body, ac.signal, path);
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.activeControllers.delete(ac);
    }
  }

  private async *dispatchStream(
    path: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): AsyncIterable<string | Uint8Array> {
    const handler = this.streamHandlers.get(stripQuery(path));
    if (!handler) {
      throw new Error(`Unknown stream path: ${path}`);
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
      yield* handler(body, ac.signal, path);
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.activeControllers.delete(ac);
    }
  }

  protected dispatchScopedCall(
    scope: readonly string[],
    path: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): Promise<TransportPayload | void> {
    const resolved = extractScopedPath(scope, path);
    return this.resolveScope(resolved.scope).dispatchCall(resolved.path, body, signal);
  }

  protected dispatchScopedStream(
    scope: readonly string[],
    path: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): AsyncIterable<string | Uint8Array> {
    const resolved = extractScopedPath(scope, path);
    return this.resolveScope(resolved.scope).dispatchStream(resolved.path, body, signal);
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

export class RootServerTransport extends ServerTransport {
  handleCall(
    scope: readonly string[],
    path: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): Promise<TransportPayload | void> {
    return this.dispatchScopedCall(scope, path, body, signal);
  }

  handleStream(
    scope: readonly string[],
    path: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): AsyncIterable<string | Uint8Array> {
    return this.dispatchScopedStream(scope, path, body, signal);
  }
}

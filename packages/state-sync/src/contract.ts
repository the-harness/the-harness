import type { TransportClient } from "@harness/transport";
import { getCurrentScope, onScopeDispose, watch, type EffectScope } from "reactivity";

export interface StateSyncStreamMessage<TSnapshot = unknown, TFrame = unknown> {
  readonly type: "snapshot" | "frame";
  readonly snapshot?: TSnapshot;
  readonly frame?: TFrame;
}

export interface StateSyncClientPaths {
  readonly rpcPath: string;
  readonly streamPath: string;
}

export interface StateSyncClientTarget<TSnapshot = unknown, TFrame = unknown> {
  reset(snapshot: TSnapshot): void;
  receive(frame: TFrame): void;
}

// Extensible interface: external packages can implement a server host for custom synced data structures.
export interface StateSyncHost<TSnapshot = unknown, TFrame = unknown, TPatch = unknown> {
  snapshot(): TSnapshot;
  subscribe(listener: (frame: TFrame) => void): () => void;
  apply?(patch: TPatch): unknown;
}

// Extensible interface: external packages can implement a custom StateSyncEndpoint for any synced data structure.
export interface StateSyncEndpoint<
  TClient = unknown,
  THost extends StateSyncHost<any, any, any> = StateSyncHost<any, any, any>,
  TPatch = unknown,
  TWritable extends boolean = boolean,
> {
  readonly kind: string;
  readonly writable: TWritable;
  // Called inside an active EffectScope; the client must release its resources when that scope stops.
  createClient(transport: TransportClient, paths: StateSyncClientPaths): TClient;
  readonly __host?: THost;
  readonly __patch?: TPatch;
}

export type StateSyncEndpoints = Record<string, StateSyncEndpoint<any, any, any, any>>;

export interface StateSyncContract<T extends StateSyncEndpoints = StateSyncEndpoints> {
  readonly namespace: string;
  readonly endpoints: {
    readonly [K in keyof T]: T[K] & { readonly readRoute: string } & (T[K]["writable"] extends true
      ? { readonly writeRoute: string }
      : {});
  };
}

export type StateSyncClient<T extends StateSyncEndpoints> = {
  readonly [K in keyof T]: T[K] extends StateSyncEndpoint<infer TClient, any, any, any>
    ? TClient
    : never;
};

export function assertActiveScope(owner: string): EffectScope {
  const scope = getCurrentScope();
  if (scope === undefined) {
    throw new Error(`${owner} must be created inside an active EffectScope`);
  }
  return scope;
}

// Publishes outside the tracking effect so writes made by listeners are published next, in order.
export function watchPublish(track: () => void, publish: () => void): () => boolean {
  let publishing = false;
  let dirty = false;
  watch(
    () => {
      track();
      return {};
    },
    () => {
      dirty = true;
      if (publishing) return;
      publishing = true;
      try {
        while (dirty) {
          dirty = false;
          publish();
        }
      } finally {
        publishing = false;
      }
    },
    { flush: "sync" },
  );
  return () => publishing;
}

export function createScopedPatchSender(transport: TransportClient, rpcPath: string) {
  assertActiveScope("createScopedPatchSender()");
  const controller = new AbortController();
  const { signal } = controller;
  onScopeDispose(() => controller.abort());
  return async (patch: unknown): Promise<unknown> => {
    if (signal.aborted) return;
    try {
      const res = await transport.call(rpcPath, {
        body: patch === undefined ? undefined : JSON.stringify(patch),
        signal,
      });
      return typeof res === "string" ? JSON.parse(res) : res;
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  };
}

function isPermanentStreamError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.startsWith("Unknown stream route:") || error.message.startsWith("Forbidden:"))
  );
}

function waitToReconnect(signal: AbortSignal, delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function connectStreamEndpoint<TSnapshot, TFrame>(
  transport: TransportClient,
  streamPath: string,
  target: StateSyncClientTarget<TSnapshot, TFrame>,
): void {
  assertActiveScope("connectStreamEndpoint()");
  const controller = new AbortController();
  onScopeDispose(() => controller.abort());
  void (async () => {
    let delayMs = 1_000;
    while (!controller.signal.aborted) {
      try {
        for await (const msg of transport.stream(streamPath, { signal: controller.signal })) {
          if (controller.signal.aborted) return;
          delayMs = 1_000;
          const payload = (
            typeof msg === "string" ? JSON.parse(msg) : msg
          ) as StateSyncStreamMessage<TSnapshot, TFrame>;
          if (payload.type === "snapshot") {
            target.reset(payload.snapshot as TSnapshot);
          } else if (payload.type === "frame") {
            target.receive(payload.frame as TFrame);
          }
        }
      } catch (error) {
        if (isPermanentStreamError(error)) return;
        // The next subscription starts with a fresh snapshot.
      }
      if (!controller.signal.aborted) {
        await waitToReconnect(controller.signal, delayMs);
        delayMs = Math.min(delayMs * 2, 10_000);
      }
    }
  })();
}

export function defineStateSyncContract<T extends StateSyncEndpoints>(
  namespace: string,
  endpoints: T,
): StateSyncContract<T> {
  const bound: Record<string, unknown> = {};
  for (const [name, endpoint] of Object.entries(endpoints)) {
    const readRoute = `stream:state-sync:${namespace}.${name}`;
    bound[name] = endpoint.writable
      ? {
          ...endpoint,
          readRoute,
          writeRoute: `rpc:state-sync:${namespace}.${name}`,
        }
      : {
          ...endpoint,
          readRoute,
        };
  }
  return {
    namespace,
    endpoints: bound as StateSyncContract<T>["endpoints"],
  };
}

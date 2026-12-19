import { optionalInject } from "@harness/di";
import { ServerTransport } from "@harness/transport";
import { getCurrentScope, onScopeDispose } from "reactivity";
import type {
  StateSyncContract,
  StateSyncEndpoint,
  StateSyncEndpoints,
  StateSyncHost,
  StateSyncStreamMessage,
} from "./contract.ts";

export interface StateSyncContext {
  readonly signal?: AbortSignal;
}

export type StateSyncHostFor<E extends StateSyncEndpoint<any, any, any>> =
  E extends StateSyncEndpoint<any, infer THost, any> ? THost : never;

export type StateSyncHosts<T extends StateSyncEndpoints> = {
  readonly [K in keyof T]: (ctx: StateSyncContext) => StateSyncHostFor<T[K]>;
};

function decodeWireJson(body: unknown, input?: string): unknown {
  if (typeof body === "string") {
    return JSON.parse(body);
  }
  if (input !== undefined) {
    return JSON.parse(input);
  }
  return undefined;
}

export async function* streamStateSyncHost<TSnapshot, TFrame>(
  host: Pick<StateSyncHost<TSnapshot, TFrame>, "snapshot" | "subscribe">,
  signal: AbortSignal,
): AsyncGenerator<StateSyncStreamMessage<TSnapshot, TFrame>> {
  if (signal.aborted) return;
  const queue: StateSyncStreamMessage<TSnapshot, TFrame>[] = [
    { type: "snapshot", snapshot: host.snapshot() },
  ];
  let notify: (() => void) | undefined;

  let unsubscribe: (() => void) | undefined = host.subscribe((frame) => {
    queue.push({ type: "frame", frame });
    notify?.();
    notify = undefined;
  });

  const onAbort = () => {
    unsubscribe?.();
    unsubscribe = undefined;
    queue.length = 0;
    notify?.();
    notify = undefined;
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    while (!signal.aborted) {
      if (queue.length > 0) {
        yield queue.shift()!;
      } else {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    unsubscribe?.();
  }
}

export class StateSyncServerService {
  private readonly defaultServerTransport = optionalInject(ServerTransport);

  useHandlers<T extends StateSyncEndpoints>(
    contract: StateSyncContract<T>,
    hosts: StateSyncHosts<T>,
  ): void {
    if (getCurrentScope() === undefined) {
      throw new Error("useHandlers() requires an active EffectScope");
    }
    let current: ServerTransport | undefined;
    try {
      current = optionalInject(ServerTransport);
    } catch {
      current = undefined;
    }
    const serverTransport = current ?? this.defaultServerTransport;
    if (!serverTransport) throw new Error("unknown service 'ServerTransport'");

    const lifetime = new AbortController();
    onScopeDispose(() => lifetime.abort());

    for (const [name, endpoint] of Object.entries(contract.endpoints)) {
      const resolveHost = hosts[name as keyof T];
      const namespace = `state-sync:${contract.namespace}`;
      const { writable } = endpoint;
      const rpcRoute = `rpc:${namespace}.${name}`;
      const streamRoute = `stream:${namespace}.${name}`;

      // Keep wire payloads encoded so hosts decode via their own codec once (preserving cache/isWireEqual).
      serverTransport.useCall(rpcRoute, async (body, reqSignal, input) => {
        if (!writable) {
          throw new Error(
            `State-sync path is read-only: /state-sync/${contract.namespace}.${name}`,
          );
        }
        const signal = reqSignal
          ? AbortSignal.any([lifetime.signal, reqSignal])
          : lifetime.signal;
        signal.throwIfAborted();
        const patch = decodeWireJson(body, input);
        const host = resolveHost({ signal });
        signal.throwIfAborted();
        if (typeof host.apply !== "function") {
          throw new Error(`State-sync host does not support patches: ${namespace}.${name}`);
        }
        const result = await host.apply(patch);
        if (result === undefined) return undefined;
        return JSON.stringify(result);
      });

      serverTransport.useStream(streamRoute, async function* (_body, reqSignal) {
        const signal = reqSignal
          ? AbortSignal.any([lifetime.signal, reqSignal])
          : lifetime.signal;
        if (signal.aborted) return;
        for await (const chunk of streamStateSyncHost(resolveHost({ signal }), signal)) {
          yield JSON.stringify(chunk);
        }
      });
    }
  }
}

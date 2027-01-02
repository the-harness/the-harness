import { optionalInject } from "@harness/di";
import { ServerTransport, type TransportMeta } from "@harness/transport";
import { effectScope, getCurrentScope, onScopeDispose, type EffectScope } from "reactivity";
import type { z } from "zod";
import {
  watchPublish,
  type StateSyncContract,
  type StateSyncEndpoint,
  type StateSyncEndpoints,
  type StateSyncHost,
  type StateSyncStreamMessage,
} from "./contract.ts";
import type { StateSyncArrayEndpoint } from "./primitives/array.ts";
import { diffArray } from "./primitives/arrayDiff.ts";
import { defaultSerialize, isWireEqual } from "./primitives/codec.ts";
import type { StateSyncRecordEndpoint } from "./primitives/record.ts";
import type { StateSyncValueEndpoint } from "./primitives/value.ts";

export interface StateSyncContext {
  readonly signal?: AbortSignal;
  readonly meta: TransportMeta;
}

export type StateSyncHostFor<E extends StateSyncEndpoint<any, any, any, any>> =
  E extends StateSyncEndpoint<any, infer THost, any, any> ? THost : never;

export type StateSyncValueFor<E> =
  E extends StateSyncValueEndpoint<infer T>
    ? z.infer<T>
    : E extends StateSyncArrayEndpoint<infer T, any>
      ? readonly z.infer<T>[]
      : E extends StateSyncRecordEndpoint<infer T>
        ? ReadonlyMap<string, z.infer<T>> | Readonly<Record<string, z.infer<T>>>
        : never;

export type StateSyncHosts<T extends StateSyncEndpoints> = {
  readonly [K in keyof T]: (
    ctx: StateSyncContext,
  ) => StateSyncHostFor<T[K]> | StateSyncValueFor<T[K]>;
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

function isStateSyncHost(value: unknown): value is StateSyncHost<any, any, any> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as StateSyncHost).snapshot === "function" &&
    typeof (value as StateSyncHost).subscribe === "function"
  );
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

const PLAIN_ARRAY_CODEC = {
  isEqual: (a: unknown, b: unknown) =>
    Object.is(a, b) || isWireEqual(defaultSerialize(a), defaultSerialize(b)),
};

async function* streamStateSyncEndpoint(
  endpoint: StateSyncEndpoint<any, any, any, any>,
  resolveHost: (ctx: StateSyncContext) => unknown,
  signal: AbortSignal,
  meta: TransportMeta,
): AsyncGenerator<StateSyncStreamMessage<unknown, unknown>> {
  if (signal.aborted) return;
  const streamScope = effectScope(true);
  const queue: StateSyncStreamMessage<unknown, unknown>[] = [];
  let notify: (() => void) | undefined;
  let activeHost: StateSyncHost<any, any, any> | undefined;
  let unsubscribeHost: (() => void) | undefined;
  let hostEvalScope: EffectScope | undefined;

  const wake = () => {
    const fn = notify;
    notify = undefined;
    fn?.();
  };
  const push = (msg: StateSyncStreamMessage<unknown, unknown>) => {
    if (signal.aborted) return;
    queue.push(msg);
    wake();
  };

  let hasPlainPublished = false;
  let plainValueWire: unknown;
  let plainArrayItems: readonly unknown[] = [];
  let plainArrayRev = 0;
  let plainRecordWires = new Map<string, unknown>();

  const clearHostSubscription = () => {
    unsubscribeHost?.();
    unsubscribeHost = undefined;
    activeHost = undefined;
    hostEvalScope?.stop();
    hostEvalScope = undefined;
  };

  let latestEvaluation: { resolved: unknown; scope: EffectScope } | undefined;

  const applyResolved = () => {
    const current = latestEvaluation;
    if (!current) return;
    latestEvaluation = undefined;
    const { resolved, scope: evalScope } = current;

    if (isStateSyncHost(resolved)) {
      hasPlainPublished = false;
      plainArrayItems = [];
      plainRecordWires = new Map();
      if (resolved === activeHost) {
        evalScope.stop();
        return;
      }
      clearHostSubscription();
      hostEvalScope = evalScope;
      activeHost = resolved;
      push({ type: "snapshot", snapshot: resolved.snapshot() });
      unsubscribeHost = resolved.subscribe((frame: unknown) => {
        push({ type: "frame", frame });
      });
      return;
    }

    evalScope.stop();
    if (activeHost !== undefined) {
      clearHostSubscription();
      hasPlainPublished = false;
    }

    if (endpoint.kind === "value") {
      const nextWire = defaultSerialize(resolved);
      if (!hasPlainPublished) {
        plainValueWire = nextWire;
        hasPlainPublished = true;
        push({ type: "snapshot", snapshot: { value: nextWire } });
      } else if (!isWireEqual(plainValueWire, nextWire)) {
        plainValueWire = nextWire;
        push({ type: "frame", frame: { type: "value", value: nextWire } });
      }
      return;
    }

    if (endpoint.kind === "array") {
      const nextItems = Array.isArray(resolved) ? [...resolved] : [];
      if (!hasPlainPublished) {
        plainArrayItems = nextItems;
        plainArrayRev = 0;
        hasPlainPublished = true;
        push({
          type: "snapshot",
          snapshot: {
            rev: 0,
            items: nextItems.map((item) => defaultSerialize(item)),
          },
        });
      } else {
        const ops = diffArray(plainArrayItems, nextItems, PLAIN_ARRAY_CODEC);
        if (ops.length > 0) {
          plainArrayItems = nextItems;
          plainArrayRev += 1;
          push({
            type: "frame",
            frame: { rev: plainArrayRev, ops },
          });
        }
      }
      return;
    }

    if (endpoint.kind === "record") {
      const entries: Array<readonly [string, unknown]> =
        resolved instanceof Map
          ? [...resolved.entries()]
          : typeof resolved === "object" && resolved !== null
            ? Object.entries(resolved as Record<string, unknown>)
            : [];
      const nextWires = new Map<string, unknown>();
      if (!hasPlainPublished) {
        for (const [key, value] of entries) {
          if (value !== undefined) {
            nextWires.set(key, defaultSerialize(value));
          }
        }
        plainRecordWires = nextWires;
        hasPlainPublished = true;
        push({
          type: "snapshot",
          snapshot: { entries: Object.fromEntries(nextWires) },
        });
      } else {
        let set: Record<string, unknown> | undefined;
        let deleted: string[] | undefined;
        for (const [key, value] of entries) {
          if (value === undefined) continue;
          const wire = defaultSerialize(value);
          nextWires.set(key, wire);
          if (!plainRecordWires.has(key) || !isWireEqual(plainRecordWires.get(key), wire)) {
            (set ??= {})[key] = wire;
          }
        }
        for (const key of plainRecordWires.keys()) {
          if (!nextWires.has(key)) (deleted ??= []).push(key);
        }
        if (set !== undefined || deleted !== undefined) {
          plainRecordWires = nextWires;
          push({
            type: "frame",
            frame: { type: "patch", set, delete: deleted },
          });
        }
      }
      return;
    }

    throw new Error(`Custom StateSyncEndpoint "${endpoint.kind}" requires a StateSyncHost`);
  };

  const cleanup = () => {
    latestEvaluation?.scope.stop();
    latestEvaluation = undefined;
    clearHostSubscription();
    streamScope.stop();
  };

  const onAbort = () => {
    cleanup();
    queue.length = 0;
    wake();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    streamScope.run(() => {
      watchPublish(
        () => {
          latestEvaluation?.scope.stop();
          const evalScope = effectScope();
          const resolved = evalScope.run(() => resolveHost({ signal, meta }));
          if (!isStateSyncHost(resolved)) {
            if (endpoint.kind === "array" && Array.isArray(resolved)) {
              void [...resolved];
            } else if (endpoint.kind === "record") {
              if (resolved instanceof Map) {
                for (const _ of resolved);
              } else if (typeof resolved === "object" && resolved !== null) {
                for (const k of Object.keys(resolved)) {
                  void (resolved as Record<string, unknown>)[k];
                }
              }
            }
          }
          latestEvaluation = { resolved, scope: evalScope };
        },
        () => {
          applyResolved();
        },
      );
      applyResolved();
    });

    while (!signal.aborted) {
      if (queue.length > 0) {
        yield queue.shift()!;
      } else {
        await new Promise<void>((resolve) => {
          notify = resolve;
          if (queue.length > 0 || signal.aborted) {
            notify = undefined;
            resolve();
          }
        });
      }
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    cleanup();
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
      serverTransport.useCall(rpcRoute, async (body, reqSignal, input, meta) => {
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
        const callScope = effectScope(true);
        const onAbort = () => callScope.stop();
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          const resolved = callScope.run(() => resolveHost({ signal, meta }));
          signal.throwIfAborted();
          if (!isStateSyncHost(resolved) || typeof resolved.apply !== "function") {
            throw new Error(`State-sync host does not support patches: ${namespace}.${name}`);
          }
          const result = await resolved.apply(patch);
          if (result === undefined) return undefined;
          return JSON.stringify(result);
        } finally {
          signal.removeEventListener("abort", onAbort);
          callScope.stop();
        }
      });

      serverTransport.useStream(streamRoute, async function* (_body, reqSignal, _input, meta) {
        const signal = reqSignal
          ? AbortSignal.any([lifetime.signal, reqSignal])
          : lifetime.signal;
        if (signal.aborted) return;
        for await (const chunk of streamStateSyncEndpoint(endpoint, resolveHost, signal, meta)) {
          yield JSON.stringify(chunk);
        }
      });
    }
  }
}

import { optionalInject } from "@harness/di";
import { RpcClientService, type RpcClient } from "@harness/rpc";
import { StreamClientService, type StreamClient } from "@harness/stream";
import { effectScope, getCurrentScope, onScopeDispose, shallowReactive, type EffectScope } from "reactivity";
import { ConfigRpcContract, ConfigStreamContract, type ConfigStreamEvent } from "../contract.ts";

interface BucketEntry {
  readonly raw: Map<string, unknown>;
  readonly wrapped: Map<string, unknown>;
  readonly pendingKeys: Map<string, number>;
  readonly scope: EffectScope;
  readonly rpc: RpcClient<typeof ConfigRpcContract.endpoints> | undefined;
  readonly stream: StreamClient<typeof ConfigStreamContract.endpoints> | undefined;
  writeChain: Promise<void>;
  pendingClear: number;
  refCount: number;
  controller: AbortController | undefined;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class UiConfigStoreService {
  private readonly rpcClient = optionalInject(RpcClientService);
  private readonly streamClient = optionalInject(StreamClientService);
  private readonly buckets = new Map<string, BucketEntry>();

  constructor() {
    onScopeDispose(() => {
      for (const entry of this.buckets.values()) {
        entry.controller?.abort();
        entry.scope.stop();
      }
      this.buckets.clear();
    });
  }

  useBucket(name: string): Map<string, unknown> {
    if (!getCurrentScope()?.active) {
      throw new Error("UiConfigStoreService.useBucket() requires an active EffectScope");
    }
    let entry = this.buckets.get(name);
    if (!entry) {
      entry = this.createEntry(name);
      this.buckets.set(name, entry);
      this.startStream(name, entry);
    }
    entry.refCount++;
    const current = entry;
    onScopeDispose(() => {
      current.refCount--;
      if (current.refCount <= 0 && this.buckets.get(name) === current) {
        current.controller?.abort();
        current.controller = undefined;
        current.scope.stop();
        this.buckets.delete(name);
      }
    });
    return entry.wrapped;
  }

  private createEntry(name: string): BucketEntry {
    const raw = shallowReactive(new Map<string, unknown>());
    const pendingKeys = new Map<string, number>();
    const scope = effectScope(true);
    const rpc = scope.run(() => this.rpcClient?.use(ConfigRpcContract));
    const stream = scope.run(() => this.streamClient?.use(ConfigStreamContract));
    const entry: BucketEntry = {
      raw,
      wrapped: null as unknown as Map<string, unknown>,
      pendingKeys,
      scope,
      rpc,
      stream,
      writeChain: Promise.resolve(),
      pendingClear: 0,
      refCount: 0,
      controller: undefined,
    };

    const enqueueWrite = (task: () => Promise<void>, onDone: () => void): void => {
      entry.writeChain = entry.writeChain
        .then(task)
        .catch(() => {})
        .finally(onDone);
    };

    const bumpKey = (key: string): number => {
      const next = (pendingKeys.get(key) ?? 0) + 1;
      pendingKeys.set(key, next);
      return next;
    };
    const settleKey = (key: string, token: number): void => {
      if (pendingKeys.get(key) === token) pendingKeys.delete(key);
    };

    const wrapped = new Proxy(raw, {
      get: (target, prop) => {
        if (prop === "set") {
          return (key: string, value: unknown) => {
            if (value === undefined) {
              wrapped.delete(key);
              return wrapped;
            }
            target.set(key, value);
            if (entry.rpc) {
              const rpc = entry.rpc;
              const token = bumpKey(key);
              enqueueWrite(
                () => rpc.set({ bucket: name, key, value }),
                () => settleKey(key, token),
              );
            }
            return wrapped;
          };
        }
        if (prop === "delete") {
          return (key: string) => {
            const existed = target.delete(key);
            if (entry.rpc) {
              const rpc = entry.rpc;
              const token = bumpKey(key);
              enqueueWrite(
                () => rpc.delete({ bucket: name, key }),
                () => settleKey(key, token),
              );
            }
            return existed;
          };
        }
        if (prop === "clear") {
          return () => {
            target.clear();
            pendingKeys.clear();
            if (entry.rpc) {
              const rpc = entry.rpc;
              const token = ++entry.pendingClear;
              enqueueWrite(
                () => rpc.clear({ bucket: name }),
                () => {
                  if (entry.pendingClear === token) entry.pendingClear = 0;
                },
              );
            }
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    (entry as { wrapped: Map<string, unknown> }).wrapped = wrapped;
    return entry;
  }

  private applyEvent(entry: BucketEntry, event: ConfigStreamEvent): void {
    if (entry.pendingClear > 0) return;
    if (event.type === "snapshot") {
      const next = new Map(event.entries);
      for (const key of [...entry.raw.keys()]) {
        if (!next.has(key) && !entry.pendingKeys.has(key)) {
          entry.raw.delete(key);
        }
      }
      for (const [key, value] of next) {
        if (!entry.pendingKeys.has(key) && !Object.is(entry.raw.get(key), value)) {
          entry.raw.set(key, value);
        }
      }
      return;
    }
    if (event.type === "set") {
      if (!entry.pendingKeys.has(event.key) && !Object.is(entry.raw.get(event.key), event.value)) {
        entry.raw.set(event.key, event.value);
      }
      return;
    }
    if (event.type === "delete") {
      if (!entry.pendingKeys.has(event.key)) {
        entry.raw.delete(event.key);
      }
      return;
    }
    if (event.type === "clear") {
      for (const key of [...entry.raw.keys()]) {
        if (!entry.pendingKeys.has(key)) {
          entry.raw.delete(key);
        }
      }
    }
  }

  private startStream(name: string, entry: BucketEntry): void {
    const stream = entry.stream;
    if (!stream) return;
    const controller = new AbortController();
    entry.controller = controller;
    void (async () => {
      let delayMs = 200;
      while (!controller.signal.aborted) {
        try {
          const subscribe = stream.subscribe as (
            input: { bucket: string },
            signal?: AbortSignal,
          ) => AsyncIterable<ConfigStreamEvent>;
          for await (const event of subscribe({ bucket: name }, controller.signal)) {
            if (controller.signal.aborted) break;
            delayMs = 200;
            this.applyEvent(entry, event);
          }
        } catch (err) {
          if (
            controller.signal.aborted ||
            (err instanceof Error && err.message.startsWith("Forbidden:"))
          ) {
            break;
          }
        }
        if (controller.signal.aborted) break;
        await sleep(delayMs, controller.signal);
        delayMs = Math.min(delayMs * 2, 5_000);
      }
    })();
  }
}

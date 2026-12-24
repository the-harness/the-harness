import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import { ConfigRpcContract, ConfigStreamContract, type ConfigStreamEvent } from "./contract.ts";
import { ConfigStoreService } from "./index.ts";

export const useConfigRpcHandlers = defineSetup(() => {
  const store = inject(ConfigStoreService);
  inject(RpcServerService).useHandlers(ConfigRpcContract, {
    set: ({ bucket, key, value }) => {
      store.bucket(bucket).set(key, value);
    },
    delete: ({ bucket, key }) => {
      store.bucket(bucket).delete(key);
    },
    clear: ({ bucket }) => {
      store.bucket(bucket).clear();
    },
  });
});

export const useConfigStreamHandlers = defineSetup(() => {
  const store = inject(ConfigStoreService);
  inject(StreamServerService).useHandlers(ConfigStreamContract, {
    subscribe: ({ bucket }, ctx) =>
      (async function* (): AsyncGenerator<ConfigStreamEvent> {
        const queue: ConfigStreamEvent[] = [];
        let wake: (() => void) | undefined;
        let closed = ctx.signal?.aborted ?? false;

        const enqueue = (event: ConfigStreamEvent) => {
          if (closed) return;
          queue.push(event);
          wake?.();
          wake = undefined;
        };

        const unsubscribe = store.subscribe(bucket, enqueue);
        const onAbort = () => {
          closed = true;
          wake?.();
          wake = undefined;
        };
        ctx.signal?.addEventListener("abort", onAbort, { once: true });

        try {
          yield { type: "snapshot", entries: store.snapshot(bucket).map(([k, v]) => [k, v]) };
          while (!closed) {
            if (queue.length === 0) {
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
            while (queue.length > 0 && !closed) {
              yield queue.shift()!;
            }
          }
        } finally {
          closed = true;
          ctx.signal?.removeEventListener("abort", onAbort);
          unsubscribe();
        }
      })(),
  });
});

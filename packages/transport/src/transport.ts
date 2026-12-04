import { computed, type ComputedRef } from "reactivity";

export type TransportPayload = string | Uint8Array | ReadableStream<Uint8Array>;

// 可拓展接口：通过继承 Transport 接入底层通信传输（HTTP/WS/Memory）
export abstract class Transport {
  readonly optimisticWindowMs: ComputedRef<number> = computed(() => {
    // Give the state update time to follow the request round trip.
    return Math.min(2_000, Math.max(200, Math.ceil(2 * (this.roundTripTimeMs ?? 0))));
  });

  protected get roundTripTimeMs(): number | undefined {
    return undefined;
  }

  abstract call(
    path: string,
    body?: TransportPayload,
    signal?: AbortSignal,
  ): Promise<TransportPayload | void>;

  abstract stream(
    path: string,
    body?: TransportPayload,
    signal?: AbortSignal,
  ): AsyncIterable<string | Uint8Array>;
}

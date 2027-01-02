import {
  dispatchServerCall,
  dispatchServerStream,
  TransportClient,
  type ServerTransport,
  type TransportCallOptions,
  type TransportMeta,
  type TransportPayload,
} from "@harness/transport";

export class DirectTransportClient extends TransportClient {
  private readonly defaultMeta: TransportMeta | undefined;

  constructor(private readonly server: ServerTransport, defaultMeta?: TransportMeta) {
    super();
    this.defaultMeta = defaultMeta;
  }

  override async call(
    route: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    options?.signal?.throwIfAborted();
    return dispatchServerCall(
      this.server,
      route,
      options?.meta === undefined && this.defaultMeta !== undefined
        ? { ...options, meta: this.defaultMeta }
        : options,
    );
  }

  override async *stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    if (options?.signal?.aborted) return;
    yield* dispatchServerStream(
      this.server,
      route,
      options?.meta === undefined && this.defaultMeta !== undefined
        ? { ...options, meta: this.defaultMeta }
        : options,
    );
  }
}

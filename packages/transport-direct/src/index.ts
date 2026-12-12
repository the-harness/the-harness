import {
  dispatchServerCall,
  dispatchServerStream,
  TransportClient,
  type ServerTransport,
  type TransportCallOptions,
  type TransportPayload,
} from "@harness/transport";

export class DirectTransportClient extends TransportClient {
  private readonly server: ServerTransport;

  constructor(server: ServerTransport) {
    super();
    this.server = server;
  }

  override async call(
    route: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    options?.signal?.throwIfAborted();
    return dispatchServerCall(this.server, route, options);
  }

  override async *stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    if (options?.signal?.aborted) return;
    yield* dispatchServerStream(this.server, route, options);
  }
}

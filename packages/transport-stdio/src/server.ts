import http2, { type ClientHttp2Session } from "node:http2";
import type { Readable, Writable } from "node:stream";
import { inject } from "@harness/di";
import {
  ServerTransport,
  TransportClient,
  type TransportCallOptions,
  type TransportPayload,
} from "@harness/transport";
import { getCurrentScope, onScopeDispose } from "reactivity";
import { attachHttp2Shims, createStdioDuplex } from "./duplex.ts";
import { attachHttp2Server, createHttp2Client } from "./http2.ts";

export interface StdioTransportServerOptions {
  readonly serverTransport?: ServerTransport;
  readonly input?: Readable;
  readonly output?: Writable;
  readonly onClose?: () => void;
}

type Http2Client = ReturnType<typeof createHttp2Client>;

class StdioReverseTransportClient extends TransportClient {
  readonly #waitForClient: (signal?: AbortSignal) => Promise<Http2Client>;

  constructor(waitForClient: (signal?: AbortSignal) => Promise<Http2Client>) {
    super();
    this.#waitForClient = waitForClient;
  }

  override async call(
    route: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    options?.signal?.throwIfAborted();
    const client = await this.#waitForClient(options?.signal);
    return client.handleCall(route, options);
  }

  override async *stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    if (options?.signal?.aborted) return;
    const client = await this.#waitForClient(options?.signal);
    yield* client.handleStream(route, options);
  }
}

export class StdioTransportServer {
  private readonly stopServer: () => void;
  private reverseSession: ClientHttp2Session | null = null;
  private reverseClientImpl: Http2Client | undefined;
  private reverseReady = Promise.withResolvers<Http2Client>();
  private disposed = false;
  private readonly onClose: (() => void) | undefined;

  readonly reverseClient: TransportClient;

  constructor(options: StdioTransportServerOptions = {}) {
    this.reverseReady.promise.catch(() => {});
    const serverTransport = options.serverTransport ?? inject(ServerTransport);
    const { input = process.stdin, output = process.stdout, onClose } = options;
    this.onClose = onClose;

    this.reverseClient = new StdioReverseTransportClient((signal) =>
      this.waitForReverseClient(signal),
    );

    const duplex = createStdioDuplex(input, output);
    this.stopServer = attachHttp2Server(serverTransport, duplex, (stream) => {
      if (this.disposed) return;
      if (this.reverseSession && !this.reverseSession.destroyed) {
        this.reverseSession.destroy();
      }
      const reverseDuplex = attachHttp2Shims(stream);
      const session = http2.connect("http://localhost", {
        createConnection: () => reverseDuplex,
      });
      session.once("error", () => {});
      this.reverseSession = session;
      const client = createHttp2Client(
        () => {
          if (this.disposed || session.closed || session.destroyed) {
            throw new Error("Reverse stdio transport closed");
          }
          return session;
        },
        () => this.disposed,
      );
      this.reverseClientImpl = client;
      this.reverseReady.resolve(client);
    });

    const stop = () => this.dispose();
    duplex.once("end", stop);
    duplex.once("close", stop);
    if (getCurrentScope()) {
      onScopeDispose(stop);
    }
  }

  private async waitForReverseClient(signal?: AbortSignal): Promise<Http2Client> {
    if (this.disposed) {
      throw new Error("Reverse stdio transport closed");
    }
    if (this.reverseClientImpl) {
      return this.reverseClientImpl;
    }
    if (signal === undefined) {
      return this.reverseReady.promise;
    }
    signal.throwIfAborted();
    const aborted = Promise.withResolvers<never>();
    const onAbort = () => aborted.reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([this.reverseReady.promise, aborted.promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reverseClientImpl = undefined;
    this.reverseReady.reject(new Error("Reverse stdio transport closed"));
    this.stopServer();
    if (this.reverseSession && !this.reverseSession.destroyed) {
      this.reverseSession.destroy();
    }
    this.reverseSession = null;
    this.onClose?.();
  }
}

import http2, { type ClientHttp2Session } from "node:http2";
import type { Readable, Writable } from "node:stream";
import { Transport, type RootServerTransport, type TransportPayload } from "@harness/transport";
import { attachHttp2Shims, createStdioDuplex } from "./duplex.ts";
import { attachHttp2Server, createHttp2Client } from "./http2.ts";

export interface StdioRuntimeOptions {
  readonly input?: Readable;
  readonly output?: Writable;
  readonly onReverseTransport?: (transport: Transport) => void;
}

class StdioReverseTransport extends Transport {
  readonly #client: ReturnType<typeof createHttp2Client>;

  constructor(client: ReturnType<typeof createHttp2Client>) {
    super();
    this.#client = client;
  }

  override call(
    path: string,
    body?: TransportPayload,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<TransportPayload | void> {
    return this.#client.handleCall(path.replace(/^\/rpc\//, ""), [], body, signal);
  }

  override stream(
    path: string,
    body?: TransportPayload,
    signal: AbortSignal = new AbortController().signal,
  ): AsyncIterable<string | Uint8Array> {
    return this.#client.handleStream(path, [], body, signal);
  }
}

export function serveStdioRuntime(
  serverTransport: RootServerTransport,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
  options: Omit<StdioRuntimeOptions, "input" | "output"> = {},
): () => void {
  let disposed = false;
  let reverseSession: ClientHttp2Session | null = null;
  const duplex = createStdioDuplex(input, output);

  const stopServer = attachHttp2Server(
    serverTransport,
    duplex,
    options.onReverseTransport
      ? (stream) => {
          if (disposed) return;
          if (reverseSession && !reverseSession.destroyed) {
            reverseSession.destroy();
          }
          const reverseDuplex = attachHttp2Shims(stream);
          const session = http2.connect("http://localhost", {
            createConnection: () => reverseDuplex,
          });
          session.once("error", () => {});
          reverseSession = session;
          const client = createHttp2Client(
            () => {
              if (disposed || session.closed || session.destroyed) {
                throw new Error("Reverse stdio transport closed");
              }
              return session;
            },
            () => disposed,
          );
          options.onReverseTransport!(new StdioReverseTransport(client));
        }
      : undefined,
  );

  return () => {
    disposed = true;
    stopServer();
    if (reverseSession && !reverseSession.destroyed) {
      reverseSession.destroy();
    }
    reverseSession = null;
  };
}

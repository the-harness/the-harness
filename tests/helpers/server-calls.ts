import type { TransportPayload } from "../../packages/transport/src/index.ts";

interface RootTransport {
  handleCall(
    scope: readonly string[],
    path: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): Promise<TransportPayload | void>;
  handleStream(
    scope: readonly string[],
    path: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): AsyncIterable<string | Uint8Array>;
}

function encodeBody(body: unknown): TransportPayload | undefined {
  if (body === undefined) return undefined;
  if (typeof body === "string" || body instanceof Uint8Array || body instanceof ReadableStream) {
    return body;
  }
  return JSON.stringify(body);
}

// Calls a scope's RootServerTransport the way a gateway client would.
export function serverCalls(transport: unknown) {
  const root = transport as RootTransport;
  return {
    handleCall: async (
      route: string,
      scope: readonly string[],
      body?: unknown,
      signal = new AbortController().signal,
    ) => {
      const result = await root.handleCall(scope, route, encodeBody(body), signal);
      return typeof result === "string" ? JSON.parse(result) : result;
    },
    handleStream: async function* (
      path: string,
      scope: readonly string[],
      body?: unknown,
      signal = new AbortController().signal,
    ) {
      for await (const chunk of root.handleStream(scope, path, encodeBody(body), signal)) {
        yield typeof chunk === "string" ? JSON.parse(chunk) : chunk;
      }
    },
  };
}

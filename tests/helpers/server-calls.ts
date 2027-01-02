import {
  dispatchServerCall,
  dispatchServerStream,
  type ServerTransport,
  type TransportMeta,
  type TransportPayload,
} from "../../packages/transport/src/index.ts";

function encodeBody(body: unknown): TransportPayload | undefined {
  if (body === undefined) return undefined;
  if (typeof body === "string" || body instanceof Uint8Array || body instanceof ReadableStream) {
    return body;
  }
  return JSON.stringify(body);
}

function normalizeRpcRoute(route: string): string {
  if (route.startsWith("rpc:")) return route;
  return `rpc:${route.replace(/^\/rpc\//, "")}`;
}

function normalizeStreamRoute(path: string): string {
  if (path.startsWith("stream:")) return path;
  return `stream:${path.replace(/^\/stream\//, "")}`;
}

// Calls a scope's ServerTransport the way a gateway client would; pass `meta` from createOwnerMeta() when the scope enforces access.
export function serverCalls(transport: unknown, meta?: unknown) {
  const root = transport as ServerTransport;
  const requestMeta = meta as TransportMeta | undefined;
  return {
    handleCall: async (
      route: string,
      scope: readonly string[],
      body?: unknown,
      signal = new AbortController().signal,
    ) => {
      const result = await dispatchServerCall(root, normalizeRpcRoute(route), {
        scope,
        body: encodeBody(body),
        signal,
        meta: requestMeta,
      });
      return typeof result === "string" ? JSON.parse(result) : result;
    },
    handleStream: async function* (
      path: string,
      scope: readonly string[],
      body?: unknown,
      signal = new AbortController().signal,
    ) {
      for await (const chunk of dispatchServerStream(root, normalizeStreamRoute(path), {
        scope,
        body: encodeBody(body),
        signal,
        meta: requestMeta,
      })) {
        yield typeof chunk === "string" ? JSON.parse(chunk) : chunk;
      }
    },
  };
}

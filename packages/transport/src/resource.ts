import type { TransportPayload } from "./transport.ts";

export const RESOURCE_ROUTE_PREFIX = "resource:";

export interface TransportResource {
  readonly body: string | Uint8Array;
  readonly contentType: string;
  readonly etag?: string;
  readonly immutable?: boolean;
}

interface EncodedResourceMeta {
  readonly contentType: string;
  readonly etag?: string;
  readonly immutable?: boolean;
  readonly text?: true;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeResourceRoute(route: string): string {
  return `${RESOURCE_ROUTE_PREFIX}${route}`;
}

export function encodeTransportResource(resource: TransportResource): Uint8Array {
  const isText = typeof resource.body === "string";
  const meta: EncodedResourceMeta = {
    contentType: resource.contentType,
    ...(resource.etag !== undefined ? { etag: resource.etag } : {}),
    ...(resource.immutable ? { immutable: true } : {}),
    ...(isText ? { text: true } : {}),
  };
  const metaBytes = encoder.encode(JSON.stringify(meta));
  const bodyBytes = isText ? encoder.encode(resource.body as string) : (resource.body as Uint8Array);
  const out = new Uint8Array(4 + metaBytes.byteLength + bodyBytes.byteLength);
  new DataView(out.buffer).setUint32(0, metaBytes.byteLength, false);
  out.set(metaBytes, 4);
  out.set(bodyBytes, 4 + metaBytes.byteLength);
  return out;
}

export function decodeTransportResourceBytes(
  payload: TransportPayload | void,
): { readonly meta: EncodedResourceMeta; readonly bodyBytes: Uint8Array } | undefined {
  if (!(payload instanceof Uint8Array) || payload.byteLength < 4) return undefined;
  const metaLength = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(
    0,
    false,
  );
  if (4 + metaLength > payload.byteLength) return undefined;
  const meta = JSON.parse(
    decoder.decode(payload.subarray(4, 4 + metaLength)),
  ) as EncodedResourceMeta;
  const bodyBytes = payload.subarray(4 + metaLength);
  return { meta, bodyBytes };
}

export function decodeTransportResource(
  payload: TransportPayload | void,
): TransportResource | undefined {
  const decoded = decodeTransportResourceBytes(payload);
  if (!decoded) return undefined;
  return {
    body: decoded.meta.text ? decoder.decode(decoded.bodyBytes) : decoded.bodyBytes,
    contentType: decoded.meta.contentType,
    ...(decoded.meta.etag !== undefined ? { etag: decoded.meta.etag } : {}),
    ...(decoded.meta.immutable ? { immutable: true } : {}),
  };
}

import { optionalInject } from "@harness/di";
import { ServerTransport, type TransportMeta } from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import type { z } from "zod";
import type { StreamChannel, StreamContract, StreamEndpoints } from "./contract.ts";

export interface StreamContext<BI extends boolean = false> {
  readonly signal?: AbortSignal;
  readonly binaryInput: BI extends true
    ? ReadableStream<Uint8Array>
    : ReadableStream<Uint8Array> | undefined;
  readonly meta: TransportMeta;
}

type EndpointsOf<T extends StreamContract | StreamEndpoints> =
  T extends StreamContract<infer E> ? E : T;

export type StreamHandlers<T extends StreamContract | StreamEndpoints> = {
  readonly [K in keyof EndpointsOf<T>]?: EndpointsOf<T>[K] extends StreamChannel<
    infer I,
    infer C,
    infer BI
  >
    ? (input: z.infer<I>, ctx: StreamContext<BI>) => AsyncIterable<z.infer<C>>
    : never;
};

function decodeStreamInput(body: unknown, input?: string): unknown {
  if (typeof body === "string") {
    return deserializeValue(JSON.parse(body));
  }
  if (input !== undefined) {
    return deserializeValue(JSON.parse(input));
  }
  return undefined;
}

export class StreamServerService {
  private readonly defaultServerTransport = optionalInject(ServerTransport);

  useHandlers<T extends StreamEndpoints>(
    contract: StreamContract<T>,
    handlers: StreamHandlers<T>,
  ): void;
  useHandlers<
    T extends Readonly<Record<string, (input: any, ctx: StreamContext<any>) => AsyncIterable<any>>>,
  >(namespace: string, handlers: T): T;
  useHandlers(
    contractOrNamespace: StreamContract<any> | string,
    handlers: Readonly<
      Record<string, ((input: any, ctx: StreamContext<any>) => AsyncIterable<any>) | undefined>
    >,
  ): unknown {
    let current: ServerTransport | undefined;
    try {
      current = optionalInject(ServerTransport);
    } catch {
      current = undefined;
    }
    const serverTransport = current ?? this.defaultServerTransport;
    if (!serverTransport) throw new Error("unknown service 'ServerTransport'");
    const namespace =
      typeof contractOrNamespace === "string"
        ? contractOrNamespace
        : contractOrNamespace.namespace;
    const entries =
      typeof contractOrNamespace === "string"
        ? Object.entries(handlers)
        : Object.entries(contractOrNamespace.endpoints).map(
            ([name, endpoint]) => [name, handlers[name], endpoint] as const,
          );
    for (const [name, handler, endpoint] of entries) {
      if (!handler) continue;
      const route = `stream:${namespace}.${name}`;
      serverTransport.useStream(route, async function* (body, signal, input, meta) {
        const decoded = decodeStreamInput(body, input);
        const parsedInput = endpoint ? endpoint.input.parse(decoded) : decoded;
        const binaryInput = body instanceof ReadableStream ? body : undefined;
        for await (const chunk of handler(parsedInput, { signal, binaryInput, meta })) {
          yield JSON.stringify(serializeValue(chunk));
        }
      });
    }
    return handlers;
  }
}

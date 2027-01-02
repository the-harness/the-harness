import { optionalInject } from "@harness/di";
import { ServerTransport, type TransportMeta } from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import type { z } from "zod";
import type { CallEndpoint, RpcContract, RpcEndpoints } from "./contract.ts";

export interface RpcContext<BI extends boolean = false> {
  readonly signal?: AbortSignal;
  readonly binaryInput: BI extends true
    ? ReadableStream<Uint8Array>
    : ReadableStream<Uint8Array> | undefined;
  readonly meta: TransportMeta;
}

type RpcHandlerResult<O extends z.ZodTypeAny, BO extends boolean> = BO extends true
  ? ReadableStream<Uint8Array>
  : z.infer<O>;

type EndpointsOf<T extends RpcContract | RpcEndpoints> = T extends RpcContract<infer E> ? E : T;

export type RpcHandlers<T extends RpcContract | RpcEndpoints> = {
  readonly [K in keyof EndpointsOf<T>]?: EndpointsOf<T>[K] extends CallEndpoint<
    infer I,
    infer O,
    infer BI,
    infer BO
  >
    ? (
        input: z.infer<I>,
        ctx: RpcContext<BI>,
      ) => Promise<RpcHandlerResult<O, BO>> | RpcHandlerResult<O, BO>
    : never;
};

function decodeRpcInput(body: unknown, input?: string): unknown {
  if (typeof body === "string") {
    return deserializeValue(JSON.parse(body));
  }
  if (input !== undefined) {
    return deserializeValue(JSON.parse(input));
  }
  return undefined;
}

export class RpcServerService {
  private readonly defaultServerTransport = optionalInject(ServerTransport);

  useHandlers<T extends RpcEndpoints>(contract: RpcContract<T>, handlers: RpcHandlers<T>): void;
  useHandlers<
    T extends Readonly<Record<string, (input: any, ctx: RpcContext<any>) => any>>,
  >(namespace: string, handlers: T): T;
  useHandlers(
    contractOrNamespace: RpcContract<any> | string,
    handlers: Readonly<Record<string, ((input: any, ctx: RpcContext<any>) => any) | undefined>>,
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
      const route = `rpc:${namespace}.${name}`;
      serverTransport.useCall(route, async (body, signal, input, meta) => {
        const decoded = decodeRpcInput(body, input);
        const parsedInput = endpoint ? endpoint.input.parse(decoded) : decoded;
        const binaryInput = body instanceof ReadableStream ? body : undefined;
        const result = await handler(parsedInput, { signal, binaryInput, meta });
        if (endpoint?.binaryOutput && result instanceof ReadableStream) {
          return result;
        }
        if (result === undefined) return undefined;
        return JSON.stringify(serializeValue(result));
      });
    }
    return handlers;
  }
}

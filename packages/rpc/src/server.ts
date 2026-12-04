import { inject } from "@harness/di";
import { ServerTransport } from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import type { z } from "zod";
import type { CallEndpoint, RpcContract, RpcEndpoints } from "./contract.ts";

export interface RpcContext<BI extends boolean = false> {
  readonly signal?: AbortSignal;
  readonly binaryInput: BI extends true
    ? ReadableStream<Uint8Array>
    : ReadableStream<Uint8Array> | undefined;
}

type RpcHandlerResult<O extends z.ZodTypeAny, BO extends boolean> = BO extends true
  ? ReadableStream<Uint8Array>
  : z.infer<O>;

export type RpcHandlers<T extends RpcEndpoints> = {
  readonly [K in keyof T]?: T[K] extends CallEndpoint<infer I, infer O, infer BI, infer BO>
    ? (
        input: z.infer<I>,
        ctx: RpcContext<BI>,
      ) => Promise<RpcHandlerResult<O, BO>> | RpcHandlerResult<O, BO>
    : never;
};

function decodeRpcInput(body: unknown, path: string): unknown {
  if (typeof body === "string") {
    return deserializeValue(JSON.parse(body));
  }
  const q = path.indexOf("?");
  if (q !== -1) {
    const raw = new URLSearchParams(path.slice(q + 1)).get("input");
    if (raw !== null) {
      return deserializeValue(JSON.parse(raw));
    }
  }
  return undefined;
}

export class RpcServerService {
  private readonly serverTransport = inject(ServerTransport);

  useHandlers<T extends RpcEndpoints>(contract: RpcContract<T>, handlers: RpcHandlers<T>): void {
    for (const [name, endpoint] of Object.entries(contract.endpoints)) {
      const handler = handlers[name as keyof T];
      if (!handler) continue;
      const route = `${contract.namespace}.${name}`;
      this.serverTransport.useCall(route, async (body, signal, path) => {
        const input = decodeRpcInput(body, path);
        const binaryInput = body instanceof ReadableStream ? body : undefined;
        const result = await (handler as any)(input, { signal, binaryInput });
        if (endpoint.binaryOutput && result instanceof ReadableStream) {
          return result;
        }
        if (result === undefined) return undefined;
        return JSON.stringify(serializeValue(result));
      });
    }
  }
}

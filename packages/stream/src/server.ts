import { inject } from "@harness/di";
import { ServerTransport } from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import type { z } from "zod";
import type { StreamChannel, StreamContract, StreamEndpoints } from "./contract.ts";

export interface StreamContext<BI extends boolean = false> {
  readonly signal?: AbortSignal;
  readonly binaryInput: BI extends true
    ? ReadableStream<Uint8Array>
    : ReadableStream<Uint8Array> | undefined;
}

export type StreamHandlers<T extends StreamEndpoints> = {
  readonly [K in keyof T]?: T[K] extends StreamChannel<infer I, infer C, infer BI>
    ? (input: z.infer<I>, ctx: StreamContext<BI>) => AsyncIterable<z.infer<C>>
    : never;
};

function decodeStreamInput(body: unknown, path: string): unknown {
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

export class StreamServerService {
  private readonly serverTransport = inject(ServerTransport);

  useHandlers<T extends StreamEndpoints>(
    contract: StreamContract<T>,
    handlers: StreamHandlers<T>,
  ): void {
    for (const [name] of Object.entries(contract.endpoints)) {
      const handler = handlers[name as keyof T];
      if (!handler) continue;
      const path = `/stream/${contract.namespace}.${name}`;
      this.serverTransport.useStream(path, async function* (body, signal, rawPath) {
        const input = decodeStreamInput(body, rawPath);
        const binaryInput = body instanceof ReadableStream ? body : undefined;
        for await (const chunk of (handler as any)(input, { signal, binaryInput })) {
          yield JSON.stringify(serializeValue(chunk));
        }
      });
    }
  }
}

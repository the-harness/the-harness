```ts
interface StreamContract<T extends StreamEndpoints = StreamEndpoints> {
  readonly namespace: string;
  readonly endpoints: { readonly [K in keyof T]: T[K] & { readonly route: string } };
}

interface StreamContext<BI extends boolean = false> {
  readonly signal?: AbortSignal;
  readonly binaryInput: BI extends true ? ReadableStream<Uint8Array> : ReadableStream<Uint8Array> | undefined;
  readonly meta: TransportMeta;
}

function defineStreamContract<T extends StreamEndpoints>(namespace: string, endpoints: T): StreamContract<T>;

class StreamClientService {
  use<T extends StreamEndpoints>(contract: StreamContract<T>): StreamClient<T>; // Obtain ref-counted shared client for contract in current EffectScope; releases and aborts pending requests when last consumer Scope ends
  use<TApi extends object>(namespace: string): StreamApiClient<TApi>; // Call remote streaming methods under namespace by TS type without schema validation
}

class StreamServerService {
  useHandlers<T extends StreamEndpoints>(contract: StreamContract<T>, handlers: StreamHandlers<T>): void; // Validate input via endpoint.input.parse() and register to current DI Scope's ServerTransport; unregisters when Scope ends
  useHandlers<T extends Readonly<Record<string, (input: any, ctx: StreamContext<any>) => AsyncIterable<any>>>>(namespace: string, handlers: T): T;
}

function pushStream<T>(producer: (push: (chunk: T) => void) => Promise<void>): AsyncIterable<T>; // Convert callback-based push into an AsyncIterable stream
```

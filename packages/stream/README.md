```ts
class StreamClientService {
  use<T extends StreamEndpoints>(contract: StreamContract<T>): StreamClient<T>; // Obtain ref-counted shared client for contract in current EffectScope; releases and aborts pending requests when last consumer Scope ends
  use<TApi extends object>(namespace: string): StreamApiClient<TApi>; // Call remote streaming methods under namespace by TS type without schema validation
}

class StreamServerService {
  useHandlers<T extends StreamEndpoints>(contract: StreamContract<T>, handlers: StreamHandlers<T>): void; // Register to the ServerTransport of the current DI Scope; unregisters when Scope ends
  useHandlers<T extends Readonly<Record<string, (input: any, ctx: StreamContext<any>) => AsyncIterable<any>>>(namespace: string, handlers: T): T;
}

function pushStream<T>(producer: (push: (chunk: T) => void) => Promise<void>): AsyncIterable<T>; // Convert callback-based push into an AsyncIterable stream
```

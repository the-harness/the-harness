```ts
class RpcClientService {
  use<T extends RpcEndpoints>(contract: RpcContract<T>): RpcClient<T>; // Obtain ref-counted shared client for contract in current EffectScope; releases and aborts pending requests when last consumer Scope ends
  use<TApi extends object>(namespace: string): RpcApiClient<TApi>; // Call remote RPC methods under namespace by TS type without schema validation
}

class RpcServerService {
  useHandlers<T extends RpcEndpoints>(contract: RpcContract<T>, handlers: RpcHandlers<T>): void; // Register to the ServerTransport of the current DI Scope; unregisters when Scope ends
  useHandlers<T extends Readonly<Record<string, (input: any, ctx: RpcContext<any>) => any>>>(namespace: string, handlers: T): T;
}
```

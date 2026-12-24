```ts
interface RpcContract<T extends RpcEndpoints = RpcEndpoints> {
  readonly namespace: string;
  readonly endpoints: { readonly [K in keyof T]: T[K] & { readonly route: string } };
}

interface RpcContext<BI extends boolean = false> {
  readonly signal?: AbortSignal;
  readonly binaryInput: BI extends true ? ReadableStream<Uint8Array> : ReadableStream<Uint8Array> | undefined;
  readonly meta: TransportMeta;
}

function defineRpcContract<T extends RpcEndpoints>(namespace: string, endpoints: T): RpcContract<T>;

const rpc: {
  // Infer binary flags from options only. Both default to false.
  call<I extends z.ZodTypeAny, O extends z.ZodTypeAny, BI extends boolean = false, BO extends boolean = false>(
    input: I, output: O, options?: CallOptions<BI, BO>,
  ): CallEndpoint<I, O, NoInfer<BI>, NoInfer<BO>>;
};

class RpcClientService {
  use<T extends RpcEndpoints>(contract: RpcContract<T>): RpcClient<T>; // Obtain ref-counted shared client for contract in current EffectScope; releases and aborts pending requests when last consumer Scope ends
  use<TApi extends object>(namespace: string): RpcApiClient<TApi>; // Call remote RPC methods under namespace by TS type without schema validation
}

class RpcServerService {
  useHandlers<T extends RpcEndpoints>(contract: RpcContract<T>, handlers: RpcHandlers<T>): void; // Validate input via endpoint.input.parse() and register to current DI Scope's ServerTransport; unregisters when Scope ends
  useHandlers<T extends Readonly<Record<string, (input: any, ctx: RpcContext<any>) => any>>>(namespace: string, handlers: T): T;
}
```

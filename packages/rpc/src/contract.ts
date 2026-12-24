import type { z } from "zod";

export interface CallOptions<BI extends boolean = false, BO extends boolean = false> {
  readonly binaryInput?: BI;
  readonly binaryOutput?: BO;
}

export interface CallEndpoint<
  I extends z.ZodTypeAny,
  O extends z.ZodTypeAny,
  BI extends boolean = boolean,
  BO extends boolean = boolean,
> {
  readonly kind: "call";
  readonly input: I;
  readonly output: O;
  readonly binaryInput?: BI;
  readonly binaryOutput?: BO;
}

export type RpcEndpoint = CallEndpoint<z.ZodTypeAny, z.ZodTypeAny, boolean, boolean>;

export type RpcEndpoints = Record<string, RpcEndpoint>;

export interface RpcContract<T extends RpcEndpoints = RpcEndpoints> {
  readonly namespace: string;
  readonly endpoints: { readonly [K in keyof T]: T[K] & { readonly route: string } };
}

export type RpcBinaryOutput = ReadableStream<Uint8Array>;

type RpcResult<O extends z.ZodTypeAny, BO extends boolean> = BO extends true
  ? ReadableStream<Uint8Array>
  : z.infer<O>;

type EndpointsOf<T extends RpcContract | RpcEndpoints> = T extends RpcContract<infer E> ? E : T;

export type RpcClient<T extends RpcContract | RpcEndpoints> = {
  readonly [K in keyof EndpointsOf<T>]: EndpointsOf<T>[K] extends CallEndpoint<
    infer I,
    infer O,
    infer BI,
    infer BO
  >
    ? BI extends true
      ? z.infer<I> extends void
        ? (
            input: void,
            binaryInput: ReadableStream<Uint8Array>,
            signal?: AbortSignal,
          ) => Promise<RpcResult<O, BO>>
        : (
            input: z.infer<I>,
            binaryInput: ReadableStream<Uint8Array>,
            signal?: AbortSignal,
          ) => Promise<RpcResult<O, BO>>
      : z.infer<I> extends void
        ? (input?: void, signal?: AbortSignal) => Promise<RpcResult<O, BO>>
        : (input: z.infer<I>, signal?: AbortSignal) => Promise<RpcResult<O, BO>>
    : never;
};

type RpcMethodParams<F> = F extends () => any
  ? [input?: void, signal?: AbortSignal]
  : F extends (input: infer I, ...args: any[]) => any
    ? undefined extends I
      ? [input?: I, signal?: AbortSignal]
      : [input: I, signal?: AbortSignal]
    : [input?: void, signal?: AbortSignal];

type ApiOf<T> = T extends (...args: any[]) => infer R ? R : T;

export type RpcApiClient<T> = {
  readonly [K in keyof ApiOf<T>]: ApiOf<T>[K] extends (...args: any[]) => infer R
    ? (...args: RpcMethodParams<ApiOf<T>[K]>) => Promise<Awaited<R>>
    : never;
};

export const rpc = {
  call<
    I extends z.ZodTypeAny,
    O extends z.ZodTypeAny,
    BI extends boolean = false,
    BO extends boolean = false,
  >(
    input: I,
    output: O,
    options?: CallOptions<BI, BO>,
  ): CallEndpoint<I, O, NoInfer<BI>, NoInfer<BO>> {
    return {
      kind: "call",
      input,
      output,
      binaryInput: options?.binaryInput,
      binaryOutput: options?.binaryOutput,
    };
  },
};

export function defineRpcContract<T extends RpcEndpoints>(
  namespace: string,
  endpoints: T,
): RpcContract<T> {
  const bound: Record<string, unknown> = {};
  for (const [name, endpoint] of Object.entries(endpoints)) {
    bound[name] = { ...endpoint, route: `rpc:${namespace}.${name}` };
  }
  return { namespace, endpoints: bound as RpcContract<T>["endpoints"] };
}

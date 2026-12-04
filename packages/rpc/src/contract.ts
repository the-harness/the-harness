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
  readonly endpoints: T;
}

export type RpcBinaryOutput = ReadableStream<Uint8Array>;

type RpcResult<O extends z.ZodTypeAny, BO extends boolean> = BO extends true
  ? ReadableStream<Uint8Array>
  : z.infer<O>;

export type RpcClient<T extends RpcEndpoints> = {
  readonly [K in keyof T]: T[K] extends CallEndpoint<infer I, infer O, infer BI, infer BO>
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

export const rpc = {
  call<
    I extends z.ZodTypeAny,
    O extends z.ZodTypeAny,
    BI extends boolean = false,
    BO extends boolean = false,
  >(input: I, output: O, options?: CallOptions<BI, BO>): CallEndpoint<I, O, BI, BO> {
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
  return { namespace, endpoints };
}

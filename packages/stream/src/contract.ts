import type { z } from "zod";

export interface StreamChannelOptions<BI extends boolean = false> {
  readonly binaryInput?: BI;
}

export interface StreamChannel<
  I extends z.ZodTypeAny,
  C extends z.ZodTypeAny,
  BI extends boolean = boolean,
> {
  readonly input: I;
  readonly chunk: C;
  readonly binaryInput?: BI;
}

export type StreamEndpoints = Record<string, StreamChannel<z.ZodTypeAny, z.ZodTypeAny, boolean>>;

export interface StreamContract<T extends StreamEndpoints = StreamEndpoints> {
  readonly namespace: string;
  readonly endpoints: T;
}

export type StreamClient<T extends StreamEndpoints> = {
  readonly [K in keyof T]: T[K] extends StreamChannel<infer I, infer C, infer BI>
    ? BI extends true
      ? z.infer<I> extends void
        ? (
            input: void,
            binaryInput: ReadableStream<Uint8Array>,
            signal?: AbortSignal,
          ) => AsyncIterable<z.infer<C>>
        : (
            input: z.infer<I>,
            binaryInput: ReadableStream<Uint8Array>,
            signal?: AbortSignal,
          ) => AsyncIterable<z.infer<C>>
      : z.infer<I> extends void
        ? (input?: void, signal?: AbortSignal) => AsyncIterable<z.infer<C>>
        : (input: z.infer<I>, signal?: AbortSignal) => AsyncIterable<z.infer<C>>
    : never;
};

export const stream = {
  channel<I extends z.ZodTypeAny, C extends z.ZodTypeAny, BI extends boolean = false>(
    input: I,
    chunk: C,
    options?: StreamChannelOptions<BI>,
  ): StreamChannel<I, C, BI> {
    return {
      input,
      chunk,
      binaryInput: options?.binaryInput,
    };
  },
};

export function defineStreamContract<T extends StreamEndpoints>(
  namespace: string,
  endpoints: T,
): StreamContract<T> {
  return { namespace, endpoints };
}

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
  readonly endpoints: { readonly [K in keyof T]: T[K] & { readonly route: string } };
}

type EndpointsOf<T extends StreamContract | StreamEndpoints> =
  T extends StreamContract<infer E> ? E : T;

export type StreamClient<T extends StreamContract | StreamEndpoints> = {
  readonly [K in keyof EndpointsOf<T>]: EndpointsOf<T>[K] extends StreamChannel<
    infer I,
    infer C,
    infer BI
  >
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

type StreamMethodParams<F> = F extends () => any
  ? [input?: void, signal?: AbortSignal]
  : F extends (input: infer I, ...args: any[]) => any
    ? undefined extends I
      ? [input?: I, signal?: AbortSignal]
      : [input: I, signal?: AbortSignal]
    : [input?: void, signal?: AbortSignal];

type ApiOf<T> = T extends (...args: any[]) => infer R ? R : T;

export type StreamApiClient<T> = {
  readonly [K in keyof ApiOf<T>]: ApiOf<T>[K] extends (...args: any[]) => AsyncIterable<infer C>
    ? (...args: StreamMethodParams<ApiOf<T>[K]>) => AsyncIterable<C>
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
  const bound: Record<string, unknown> = {};
  for (const [name, endpoint] of Object.entries(endpoints)) {
    bound[name] = { ...endpoint, route: `stream:${namespace}.${name}` };
  }
  return { namespace, endpoints: bound as StreamContract<T>["endpoints"] };
}

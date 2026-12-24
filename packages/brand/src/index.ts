declare const BRAND: unique symbol;

export type Branded<B extends string, T = string> = T & { readonly [BRAND]: B };
export type Unbrand<T> =
  T extends Branded<infer Name, unknown> ? (T extends Branded<Name, infer Value> ? Value : T) : T;

export function brand<T extends Branded<string, unknown>>(value: Unbrand<T>): T {
  return value as unknown as T;
}

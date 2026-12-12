declare const BRAND: unique symbol;

export type Branded<B extends string, T = string> = T & { readonly [BRAND]: B };
export type Unbrand<T> = T extends infer U & { readonly [BRAND]: string } ? U : T;

export function brand<T extends Branded<string, unknown>>(value: Unbrand<T>): T {
  return value as unknown as T;
}

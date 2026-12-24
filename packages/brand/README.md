```ts
type Branded<B extends string, T = string> = T & { readonly [BRAND]: B };
type Unbrand<T> =
  T extends Branded<infer Name, unknown> ? (T extends Branded<Name, infer Value> ? Value : T) : T;

function brand<T extends Branded<string, unknown>>(value: Unbrand<T>): T;

// ./zod
function brandedSchema<T extends Branded<string, unknown>>(
  schema: z.ZodType<Unbrand<T>>,
): z.ZodType<T>;
```

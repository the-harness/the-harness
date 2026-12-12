```ts
type Branded<B extends string, T = string> = T & { readonly [BRAND]: B };
type Unbrand<T> = T extends infer U & { readonly [BRAND]: string } ? U : T;

function brand<T extends Branded<string, unknown>>(value: Unbrand<T>): T;

// ./zod
function brandedSchema<T extends Branded<string, unknown>>(
  schema: z.ZodType<Unbrand<T>>,
): z.ZodType<T>;
```

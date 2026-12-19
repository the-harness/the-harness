import type { z } from "zod";
import type { Branded, Unbrand } from "./index.ts";

export function brandedSchema<T extends Branded<string, unknown>>(
  schema: z.ZodType<Unbrand<T>>,
): z.ZodType<T> {
  return schema as unknown as z.ZodType<T>;
}

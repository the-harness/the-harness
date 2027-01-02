import { z } from "zod";

export const BillingModeSchema = z.enum(["pay-as-you-go", "subscription"]);
export type BillingMode = z.infer<typeof BillingModeSchema>;

export const TokenRatesOverrideSchema = z.object({
  input: z.number().nonnegative().optional(),
  output: z.number().nonnegative().optional(),
  cacheRead: z.number().nonnegative().optional(),
  cacheWrite: z.number().nonnegative().optional(),
  cacheWrite1h: z.number().nonnegative().optional(),
  imageOutput: z.number().nonnegative().optional(),
  currency: z.string().trim().min(1).max(32).optional(),
});
export type TokenRatesOverride = z.infer<typeof TokenRatesOverrideSchema>;

export const ProviderPricingConfigSchema = z.object({
  billingMode: BillingModeSchema.optional(),
  rateMultiplier: z.number().nonnegative().max(1000).optional(),
  currency: z.string().trim().min(1).max(32).optional(),
  pricingOverrides: z.record(z.string(), TokenRatesOverrideSchema).optional(),
});
export type ProviderPricingConfig = z.infer<typeof ProviderPricingConfigSchema>;

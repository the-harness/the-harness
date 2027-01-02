import type { LlmUsage } from "@harness/llm";
import type { ModelId, ModelProviderId } from "@harness/model";

export type UsageCostSource = "provider-reported" | "provider-calculated" | "user-override";

export interface UsageCost {
  readonly amount: number;
  readonly currency: string;
  readonly breakdown?: Readonly<Record<string, number>>;
  readonly cacheSavings?: number;
  readonly source: UsageCostSource;
}

export interface PricingContext {
  readonly providerId: ModelProviderId;
  readonly modelId: ModelId;
  readonly servedModelId?: string;
  readonly usage: LlmUsage;
  readonly createdAt: number;
}

// Extensible: implemented by providers to calculate costs for their own models.
export interface ProviderPricingStrategy {
  calculate(context: PricingContext): UsageCost | undefined;
}

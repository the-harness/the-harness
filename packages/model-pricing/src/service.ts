import type { ModelProviderId } from "@harness/model";
import { getCurrentScope, onScopeDispose } from "reactivity";
import type { PricingContext, ProviderPricingStrategy, UsageCost } from "./types.ts";

export class ModelPricingService {
  private readonly strategies = new Map<ModelProviderId, ProviderPricingStrategy>();

  use(providerId: ModelProviderId, strategy: ProviderPricingStrategy): void {
    if (getCurrentScope() === undefined) {
      throw new Error("ModelPricingService.use() requires an active EffectScope");
    }
    this.strategies.set(providerId, strategy);
    onScopeDispose(() => {
      if (this.strategies.get(providerId) === strategy) {
        this.strategies.delete(providerId);
      }
    });
  }

  price(context: PricingContext): UsageCost | undefined {
    const strategy = this.strategies.get(context.providerId);
    if (strategy === undefined) return undefined;
    return strategy.calculate(context);
  }
}

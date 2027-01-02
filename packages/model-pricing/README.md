```ts
type UsageCostSource = "provider-reported" | "provider-calculated" | "user-override";

interface UsageCost {
  readonly amount: number;
  readonly currency: string; // ISO 4217 currency code or provider-defined unit
  readonly breakdown?: Readonly<Record<string, number>>; // provider-defined cost components in the same currency
  readonly cacheSavings?: number; // optional savings from cached reads in the same currency
  readonly source: UsageCostSource;
}

interface PricingContext {
  readonly providerId: ModelProviderId;
  readonly modelId: ModelId;
  readonly servedModelId?: string;
  readonly usage: LlmUsage;
  readonly createdAt: number;
}

// Extensible: implemented by providers to calculate costs for their own models.
interface ProviderPricingStrategy {
  calculate(context: PricingContext): UsageCost | undefined;
}

class ModelPricingService {
  use(providerId: ModelProviderId, strategy: ProviderPricingStrategy): void; // registers a provider's pricing strategy for the lifetime of the current EffectScope
  price(context: PricingContext): UsageCost | undefined; // routes pricing to the provider's strategy without upper-layer pricing assumptions
}
```

```ts
// @harness/model-pricing/token-rate
interface TokenRates {
  readonly input: number; // per 1M net uncached input tokens
  readonly output: number; // per 1M output tokens
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly cacheWrite1h?: number;
  readonly imageOutput?: number;
}

interface ContextLengthTier {
  readonly aboveInputTokens: number;
  readonly rates: Partial<TokenRates>;
}

interface PricingTimeWindow {
  readonly startUtcMinute: number; // 0..1439; wrap-around supported when startUtcMinute > endUtcMinute
  readonly endUtcMinute: number;
  readonly multiplier: number;
  readonly daysOfWeek?: readonly number[]; // 0 (Sunday) .. 6 (Saturday) in UTC
}

interface TokenRateSchedule {
  readonly rates: TokenRates;
  readonly currency?: string;
  readonly tiers?: readonly ContextLengthTier[];
  readonly serviceTierMultipliers?: Readonly<Record<string, number>>;
  readonly timeWindows?: readonly PricingTimeWindow[];
}

interface TokenRateStrategyOptions {
  readonly resolveRates?: (modelId: string, context: PricingContext) => TokenRateSchedule | undefined;
  readonly catalog?: ModelsDevPricingCatalogService; // optional online catalog; falls back internally to bundled baseline pricing
  readonly vendor?: string;
  readonly getConfig?: () => ProviderPricingConfig | undefined;
  readonly getServiceTier?: (context: PricingContext) => string | undefined;
  readonly getCacheWrite1hTokens?: (usage: LlmUsage) => number | undefined;
  readonly getImageOutputTokens?: (usage: LlmUsage) => number | undefined;
  readonly currency?: string;
  readonly billingMode?: BillingMode;
  readonly rateMultiplier?: number;
  readonly serviceTierMultipliers?: Readonly<Record<string, number>>;
  readonly timeWindows?: readonly PricingTimeWindow[];
}

function createTokenRateStrategy(options: TokenRateStrategyOptions): ProviderPricingStrategy; // opt-in per-1M token pricing helper with tiers, service tiers, time windows, overrides, and subscription mode

interface ModelPricingEntry {
  readonly id: string;
  readonly vendor: string;
  readonly currency: string;
  readonly rates: TokenRates;
  readonly tiers?: readonly ContextLengthTier[];
}

class ModelsDevPricingCatalogService {
  readonly options: ModelsDevPricingCatalogOptions;
  readonly models: readonly ModelPricingEntry[] | undefined;
  refresh(signal?: AbortSignal): Promise<readonly ModelPricingEntry[]>;
  resolve(modelId: string, vendor?: string): ModelPricingEntry | undefined; // checks online snapshot first, falling back to bundled baseline pricing
}

const ProviderPricingConfigSchema: z.ZodObject<...>;
```

```ts
// @harness/model-pricing/setups
const useModelsDevPricingCatalogRefresh: (options?: ModelCatalogRefreshOptions) => void; // refreshes ModelsDevPricingCatalogService in the current EffectScope
```

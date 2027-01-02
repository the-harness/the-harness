import {
  CacheReadTokensField,
  CacheWriteTokensField,
  InputTokensField,
  OutputTokensField,
  type LlmUsage,
} from "@harness/llm";
import {
  lookupBundledModelPricing,
  type ContextLengthTier,
  type TokenRates,
} from "./bundledCatalog.ts";
import type { BillingMode, ProviderPricingConfig, TokenRatesOverride } from "./config.ts";
import type { ModelsDevPricingCatalogService } from "./modelsDevCatalog.ts";
import type { PricingContext, ProviderPricingStrategy, UsageCost, UsageCostSource } from "./types.ts";

const TOKENS_PER_MILLION = 1_000_000;

export interface PricingTimeWindow {
  readonly startUtcMinute: number;
  readonly endUtcMinute: number;
  readonly multiplier: number;
  readonly daysOfWeek?: readonly number[];
}

export interface TokenRateSchedule {
  readonly rates: TokenRates;
  readonly currency?: string;
  readonly tiers?: readonly ContextLengthTier[];
  readonly serviceTierMultipliers?: Readonly<Record<string, number>>;
  readonly timeWindows?: readonly PricingTimeWindow[];
}

export interface TokenRateStrategyOptions {
  readonly resolveRates?: (
    modelId: string,
    context: PricingContext,
  ) => TokenRateSchedule | undefined;
  readonly catalog?: ModelsDevPricingCatalogService;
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

function matchesTimeWindow(createdAt: number, window: PricingTimeWindow): boolean {
  const date = new Date(createdAt);
  if (window.daysOfWeek !== undefined && !window.daysOfWeek.includes(date.getUTCDay())) {
    return false;
  }
  const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
  if (window.startUtcMinute <= window.endUtcMinute) {
    return minute >= window.startUtcMinute && minute < window.endUtcMinute;
  }
  return minute >= window.startUtcMinute || minute < window.endUtcMinute;
}

function resolveTimeWindowMultiplier(
  createdAt: number,
  windows: readonly PricingTimeWindow[] | undefined,
): number {
  if (windows === undefined || windows.length === 0) return 1;
  for (const window of windows) {
    if (matchesTimeWindow(createdAt, window)) {
      return window.multiplier;
    }
  }
  return 1;
}

function applyContextTiers(
  base: TokenRates,
  totalInputTokens: number,
  tiers: readonly ContextLengthTier[] | undefined,
): TokenRates {
  if (tiers === undefined || tiers.length === 0) return base;
  let selected: ContextLengthTier | undefined;
  for (const tier of tiers) {
    if (totalInputTokens > tier.aboveInputTokens) {
      if (selected === undefined || tier.aboveInputTokens > selected.aboveInputTokens) {
        selected = tier;
      }
    }
  }
  if (selected === undefined) return base;
  return {
    input: selected.rates.input ?? base.input,
    output: selected.rates.output ?? base.output,
    cacheRead: selected.rates.cacheRead ?? base.cacheRead,
    cacheWrite: selected.rates.cacheWrite ?? base.cacheWrite,
    cacheWrite1h: selected.rates.cacheWrite1h ?? base.cacheWrite1h,
    imageOutput: selected.rates.imageOutput ?? base.imageOutput,
  };
}

function hasOverrideValues(override: TokenRatesOverride | undefined): boolean {
  if (override === undefined) return false;
  return (
    override.input !== undefined ||
    override.output !== undefined ||
    override.cacheRead !== undefined ||
    override.cacheWrite !== undefined ||
    override.cacheWrite1h !== undefined ||
    override.imageOutput !== undefined ||
    override.currency !== undefined
  );
}

function lookupOverride(
  overrides: Readonly<Record<string, TokenRatesOverride>> | undefined,
  context: PricingContext,
): TokenRatesOverride | undefined {
  if (overrides === undefined) return undefined;
  return (
    overrides[context.modelId] ??
    (context.servedModelId !== undefined ? overrides[context.servedModelId] : undefined)
  );
}

function lookupSchedule(
  options: TokenRateStrategyOptions,
  context: PricingContext,
): TokenRateSchedule | undefined {
  const resolveById = (modelId: string): TokenRateSchedule | undefined => {
    if (options.resolveRates !== undefined) {
      return options.resolveRates(modelId, context);
    }
    if (options.catalog !== undefined) {
      return options.catalog.resolve(modelId, options.vendor);
    }
    return lookupBundledModelPricing(modelId, options.vendor);
  };
  return (
    resolveById(context.modelId) ??
    (context.servedModelId !== undefined && context.servedModelId !== context.modelId
      ? resolveById(context.servedModelId)
      : undefined)
  );
}

export function createTokenRateStrategy(
  options: TokenRateStrategyOptions,
): ProviderPricingStrategy {
  return {
    calculate(context: PricingContext): UsageCost | undefined {
      const config = options.getConfig?.();
      const billingMode = config?.billingMode ?? options.billingMode ?? "pay-as-you-go";
      const override = lookupOverride(config?.pricingOverrides, context);
      const schedule = lookupSchedule(options, context);
      const currency =
        override?.currency ?? config?.currency ?? schedule?.currency ?? options.currency ?? "USD";

      if (billingMode === "subscription") {
        return {
          amount: 0,
          currency,
          source: "provider-calculated",
        };
      }

      const usage = context.usage;
      const inputTokens = Math.max(0, usage.get(InputTokensField) ?? 0);
      const cacheReadTokens = Math.max(0, usage.get(CacheReadTokensField) ?? 0);
      const reportedCacheWriteTokens = usage.get(CacheWriteTokensField);
      const rawCacheWriteTokens = Math.max(0, reportedCacheWriteTokens ?? 0);
      const rawCacheWrite1hTokens = Math.max(0, options.getCacheWrite1hTokens?.(usage) ?? 0);
      const cacheWrite1hTokens =
        reportedCacheWriteTokens !== undefined
          ? Math.min(rawCacheWrite1hTokens, rawCacheWriteTokens)
          : rawCacheWrite1hTokens;
      const cacheWrite5mTokens = Math.max(0, rawCacheWriteTokens - cacheWrite1hTokens);

      const totalInput = inputTokens + cacheReadTokens + rawCacheWriteTokens;
      const baseRates =
        schedule !== undefined
          ? applyContextTiers(schedule.rates, totalInput, schedule.tiers)
          : undefined;

      const effectiveInput = override?.input ?? baseRates?.input;
      const effectiveOutput = override?.output ?? baseRates?.output;
      if (effectiveInput === undefined || effectiveOutput === undefined) {
        return undefined;
      }

      const effectiveCacheRead = override?.cacheRead ?? baseRates?.cacheRead ?? effectiveInput;
      const effectiveCacheWrite = override?.cacheWrite ?? baseRates?.cacheWrite ?? effectiveInput;
      const effectiveCacheWrite1h =
        override?.cacheWrite1h ?? baseRates?.cacheWrite1h ?? effectiveCacheWrite;
      const effectiveImageOutput = override?.imageOutput ?? baseRates?.imageOutput ?? effectiveOutput;

      const serviceTier = options.getServiceTier?.(context);
      const serviceTierMultiplier =
        serviceTier !== undefined
          ? (schedule?.serviceTierMultipliers?.[serviceTier] ??
            options.serviceTierMultipliers?.[serviceTier] ??
            1)
          : 1;
      const windowMultiplier = resolveTimeWindowMultiplier(
        context.createdAt,
        schedule?.timeWindows ?? options.timeWindows,
      );
      const instanceMultiplier = config?.rateMultiplier ?? options.rateMultiplier ?? 1;
      const multiplier = serviceTierMultiplier * windowMultiplier * instanceMultiplier;

      const reportedOutputTokens = usage.get(OutputTokensField);
      const rawOutputTokens = Math.max(0, reportedOutputTokens ?? 0);
      const rawImageOutputTokens = Math.max(0, options.getImageOutputTokens?.(usage) ?? 0);
      const imageOutputTokens =
        reportedOutputTokens !== undefined
          ? Math.min(rawImageOutputTokens, rawOutputTokens)
          : rawImageOutputTokens;
      const textOutputTokens = Math.max(0, rawOutputTokens - imageOutputTokens);

      const inputCost = (inputTokens * effectiveInput * multiplier) / TOKENS_PER_MILLION;
      const outputCost = (textOutputTokens * effectiveOutput * multiplier) / TOKENS_PER_MILLION;
      const cacheReadCost =
        (cacheReadTokens * effectiveCacheRead * multiplier) / TOKENS_PER_MILLION;
      const cacheWriteCost =
        (cacheWrite5mTokens * effectiveCacheWrite * multiplier) / TOKENS_PER_MILLION;
      const cacheWrite1hCost =
        (cacheWrite1hTokens * effectiveCacheWrite1h * multiplier) / TOKENS_PER_MILLION;
      const imageOutputCost =
        (imageOutputTokens * effectiveImageOutput * multiplier) / TOKENS_PER_MILLION;

      const amount =
        inputCost +
        outputCost +
        cacheReadCost +
        cacheWriteCost +
        cacheWrite1hCost +
        imageOutputCost;

      const breakdown: Record<string, number> = {};
      if (inputCost > 0) breakdown["input"] = inputCost;
      if (outputCost > 0) breakdown["output"] = outputCost;
      if (cacheReadCost > 0) breakdown["cacheRead"] = cacheReadCost;
      if (cacheWriteCost > 0) breakdown["cacheWrite"] = cacheWriteCost;
      if (cacheWrite1hCost > 0) breakdown["cacheWrite1h"] = cacheWrite1hCost;
      if (imageOutputCost > 0) breakdown["imageOutput"] = imageOutputCost;

      const cacheSavings =
        cacheReadTokens > 0 && effectiveInput > effectiveCacheRead && multiplier > 0
          ? (cacheReadTokens * (effectiveInput - effectiveCacheRead) * multiplier) /
            TOKENS_PER_MILLION
          : undefined;

      const source: UsageCostSource = hasOverrideValues(override)
        ? "user-override"
        : "provider-calculated";

      return {
        amount,
        currency,
        ...(Object.keys(breakdown).length > 0 ? { breakdown } : {}),
        ...(cacheSavings !== undefined && cacheSavings > 0 ? { cacheSavings } : {}),
        source,
      };
    },
  };
}

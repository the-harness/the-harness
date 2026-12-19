import { fetchCatalogJson, ModelCatalogService } from "@harness/model-catalog";
import { computed, type ComputedRef } from "reactivity";
import {
  buildPricingIndex,
  lookupBundledModelPricing,
  lookupFromIndex,
  type ContextLengthTier,
  type ModelPricingEntry,
  type TokenRates,
} from "./bundledCatalog.ts";

export const DEFAULT_MODELS_DEV_URL = "https://models.dev/api.json";

export interface ModelsDevPricingCatalogOptions {
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseRates(cost: Record<string, unknown>): TokenRates | undefined {
  const input = asNonNegativeNumber(cost["input"]);
  const output = asNonNegativeNumber(cost["output"]);
  if (input === undefined || output === undefined) return undefined;
  const cacheRead = asNonNegativeNumber(cost["cache_read"]);
  const cacheWrite = asNonNegativeNumber(cost["cache_write"]);
  const cacheWrite1h = asNonNegativeNumber(cost["cache_write_1h"]);
  const imageOutput = asNonNegativeNumber(cost["image_output"]);
  return {
    input,
    output,
    ...(cacheRead !== undefined ? { cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    ...(cacheWrite1h !== undefined ? { cacheWrite1h } : {}),
    ...(imageOutput !== undefined ? { imageOutput } : {}),
  };
}

export function parseModelsDevPricing(value: unknown): readonly ModelPricingEntry[] {
  const root = asRecord(value);
  if (root === undefined) {
    throw new Error("models.dev pricing catalog response is not a JSON object");
  }

  const entries: ModelPricingEntry[] = [];
  for (const [vendorKey, vendorValue] of Object.entries(root)) {
    const vendorRecord = asRecord(vendorValue);
    const modelsRecord = asRecord(vendorRecord?.["models"]);
    if (modelsRecord === undefined) continue;

    for (const [modelKey, modelValue] of Object.entries(modelsRecord)) {
      const modelRecord = asRecord(modelValue);
      const costRecord = asRecord(modelRecord?.["cost"]);
      if (costRecord === undefined) continue;

      const rates = parseRates(costRecord);
      if (rates === undefined) continue;

      const id =
        typeof modelRecord?.["id"] === "string" && modelRecord["id"].trim().length > 0
          ? modelRecord["id"]
          : modelKey;

      const tiers: ContextLengthTier[] = [];
      const over200k = asRecord(costRecord["context_over_200k"]);
      if (over200k !== undefined) {
        const tierRates = parseRates(over200k);
        if (tierRates !== undefined) {
          tiers.push({ aboveInputTokens: 200_000, rates: tierRates });
        }
      }

      entries.push({
        id,
        vendor: vendorKey,
        currency: "USD",
        rates,
        ...(tiers.length > 0 ? { tiers } : {}),
      });
    }
  }
  return entries;
}

class ModelsDevModelCatalog extends ModelCatalogService {
  readonly #options: ModelsDevPricingCatalogOptions;

  constructor(options: ModelsDevPricingCatalogOptions) {
    super();
    this.#options = options;
  }

  protected override async load(signal?: AbortSignal): Promise<readonly ModelPricingEntry[]> {
    const payload = await fetchCatalogJson({
      url: this.#options.url ?? DEFAULT_MODELS_DEV_URL,
      headers: this.#options.headers,
      fetch: this.#options.fetch,
      signal,
    });
    return parseModelsDevPricing(payload);
  }
}

export const modelsDevCatalogSymbol = Symbol("modelsDevCatalog");

export class ModelsDevPricingCatalogService {
  readonly options: ModelsDevPricingCatalogOptions;
  readonly [modelsDevCatalogSymbol]: ModelsDevModelCatalog;

  readonly #index: ComputedRef<ReturnType<typeof buildPricingIndex> | undefined> = computed(() => {
    const entries = this.models;
    if (entries === undefined || entries.length === 0) return undefined;
    return buildPricingIndex(entries);
  });

  constructor(options: ModelsDevPricingCatalogOptions = {}) {
    this.options = options;
    this[modelsDevCatalogSymbol] = new ModelsDevModelCatalog(options);
  }

  get models(): readonly ModelPricingEntry[] | undefined {
    return this[modelsDevCatalogSymbol].models as readonly ModelPricingEntry[] | undefined;
  }

  refresh(signal?: AbortSignal): Promise<readonly ModelPricingEntry[]> {
    return this[modelsDevCatalogSymbol].refresh(signal) as Promise<readonly ModelPricingEntry[]>;
  }

  resolve(modelId: string, vendor?: string): ModelPricingEntry | undefined {
    const online = this.#index.value;
    if (online !== undefined) {
      const match = lookupFromIndex(online.byVendorAndId, online.byId, modelId, vendor);
      if (match !== undefined) return match;
    }
    return lookupBundledModelPricing(modelId, vendor);
  }
}

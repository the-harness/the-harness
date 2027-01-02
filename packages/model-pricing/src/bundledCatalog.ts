export interface TokenRates {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly cacheWrite1h?: number;
  readonly imageOutput?: number;
}

export interface ContextLengthTier {
  readonly aboveInputTokens: number;
  readonly rates: Partial<TokenRates>;
}

export interface ModelPricingEntry {
  readonly id: string;
  readonly vendor: string;
  readonly currency: string;
  readonly rates: TokenRates;
  readonly tiers?: readonly ContextLengthTier[];
}

export const BUNDLED_MODEL_PRICING: readonly ModelPricingEntry[] = [
  // Anthropic
  {
    id: "claude-opus-4-6",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
    tiers: [
      {
        aboveInputTokens: 200_000,
        rates: { input: 10, output: 37.5, cacheRead: 1, cacheWrite: 12.5, cacheWrite1h: 20 },
      },
    ],
  },
  {
    id: "claude-sonnet-4-6",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
    tiers: [
      {
        aboveInputTokens: 200_000,
        rates: { input: 6, output: 22.5, cacheRead: 0.6, cacheWrite: 7.5, cacheWrite1h: 12 },
      },
    ],
  },
  {
    id: "claude-opus-4-5",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
  },
  {
    id: "claude-sonnet-4-5",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
    tiers: [
      {
        aboveInputTokens: 200_000,
        rates: { input: 6, output: 22.5, cacheRead: 0.6, cacheWrite: 7.5, cacheWrite1h: 12 },
      },
    ],
  },
  {
    id: "claude-haiku-4-5",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25, cacheWrite1h: 2 },
  },
  {
    id: "claude-opus-4-1",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75, cacheWrite1h: 30 },
  },
  {
    id: "claude-opus-4",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75, cacheWrite1h: 30 },
  },
  {
    id: "claude-sonnet-4",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
    tiers: [
      {
        aboveInputTokens: 200_000,
        rates: { input: 6, output: 22.5, cacheRead: 0.6, cacheWrite: 7.5, cacheWrite1h: 12 },
      },
    ],
  },
  {
    id: "claude-3-7-sonnet",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
  },
  {
    id: "claude-3-5-sonnet",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  },
  {
    id: "claude-3-5-haiku",
    vendor: "anthropic",
    currency: "USD",
    rates: { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 },
  },

  // OpenAI
  {
    id: "gpt-5.4",
    vendor: "openai",
    currency: "USD",
    rates: { input: 2.5, output: 15, cacheRead: 0.25 },
  },
  {
    id: "gpt-5.3-codex",
    vendor: "openai",
    currency: "USD",
    rates: { input: 1.75, output: 14, cacheRead: 0.175 },
  },
  {
    id: "gpt-5.2",
    vendor: "openai",
    currency: "USD",
    rates: { input: 1.75, output: 14, cacheRead: 0.175 },
  },
  {
    id: "gpt-5.1",
    vendor: "openai",
    currency: "USD",
    rates: { input: 1.25, output: 10, cacheRead: 0.125 },
  },
  {
    id: "gpt-5",
    vendor: "openai",
    currency: "USD",
    rates: { input: 1.25, output: 10, cacheRead: 0.125 },
  },
  {
    id: "gpt-5-mini",
    vendor: "openai",
    currency: "USD",
    rates: { input: 0.25, output: 2, cacheRead: 0.025 },
  },
  {
    id: "gpt-5-nano",
    vendor: "openai",
    currency: "USD",
    rates: { input: 0.05, output: 0.4, cacheRead: 0.005 },
  },
  {
    id: "gpt-4.1",
    vendor: "openai",
    currency: "USD",
    rates: { input: 2, output: 8, cacheRead: 0.5 },
  },
  {
    id: "gpt-4.1-mini",
    vendor: "openai",
    currency: "USD",
    rates: { input: 0.4, output: 1.6, cacheRead: 0.1 },
  },
  {
    id: "gpt-4.1-nano",
    vendor: "openai",
    currency: "USD",
    rates: { input: 0.1, output: 0.4, cacheRead: 0.025 },
  },
  {
    id: "gpt-4o",
    vendor: "openai",
    currency: "USD",
    rates: { input: 2.5, output: 10, cacheRead: 1.25 },
  },
  {
    id: "gpt-4o-mini",
    vendor: "openai",
    currency: "USD",
    rates: { input: 0.15, output: 0.6, cacheRead: 0.075 },
  },
  {
    id: "o3",
    vendor: "openai",
    currency: "USD",
    rates: { input: 2, output: 8, cacheRead: 0.5 },
  },
  {
    id: "o3-mini",
    vendor: "openai",
    currency: "USD",
    rates: { input: 1.1, output: 4.4, cacheRead: 0.55 },
  },
  {
    id: "o4-mini",
    vendor: "openai",
    currency: "USD",
    rates: { input: 1.1, output: 4.4, cacheRead: 0.275 },
  },
  {
    id: "o1",
    vendor: "openai",
    currency: "USD",
    rates: { input: 15, output: 60, cacheRead: 7.5 },
  },

  // DeepSeek
  {
    id: "deepseek-chat",
    vendor: "deepseek",
    currency: "USD",
    rates: { input: 0.28, output: 0.42, cacheRead: 0.028 },
  },
  {
    id: "deepseek-reasoner",
    vendor: "deepseek",
    currency: "USD",
    rates: { input: 0.28, output: 0.42, cacheRead: 0.028 },
  },
  {
    id: "deepseek-v3",
    vendor: "deepseek",
    currency: "USD",
    rates: { input: 0.28, output: 0.42, cacheRead: 0.028 },
  },
  {
    id: "deepseek-r1",
    vendor: "deepseek",
    currency: "USD",
    rates: { input: 0.55, output: 2.19, cacheRead: 0.14 },
  },

  // Google Gemini
  {
    id: "gemini-2.5-pro",
    vendor: "google",
    currency: "USD",
    rates: { input: 1.25, output: 10, cacheRead: 0.3125 },
    tiers: [
      {
        aboveInputTokens: 200_000,
        rates: { input: 2.5, output: 15, cacheRead: 0.625 },
      },
    ],
  },
  {
    id: "gemini-2.5-flash",
    vendor: "google",
    currency: "USD",
    rates: { input: 0.3, output: 2.5, cacheRead: 0.075 },
  },
  {
    id: "gemini-2.5-flash-lite",
    vendor: "google",
    currency: "USD",
    rates: { input: 0.1, output: 0.4, cacheRead: 0.025 },
  },
  {
    id: "gemini-2.0-flash",
    vendor: "google",
    currency: "USD",
    rates: { input: 0.1, output: 0.4, cacheRead: 0.025 },
  },
  {
    id: "gemini-2.0-flash-lite",
    vendor: "google",
    currency: "USD",
    rates: { input: 0.075, output: 0.3 },
  },
  {
    id: "gemini-3-pro-preview",
    vendor: "google",
    currency: "USD",
    rates: { input: 2, output: 12, cacheRead: 0.2 },
    tiers: [
      {
        aboveInputTokens: 200_000,
        rates: { input: 4, output: 18, cacheRead: 0.4 },
      },
    ],
  },
  {
    id: "gemini-3-flash-preview",
    vendor: "google",
    currency: "USD",
    rates: { input: 0.5, output: 3, cacheRead: 0.05 },
  },
];

export function normalizeModelPricingId(rawId: string): string {
  let id = rawId.trim().toLowerCase();
  if (id.startsWith("models/")) {
    id = id.slice("models/".length);
  }
  const slashIndex = id.lastIndexOf("/");
  if (slashIndex >= 0) {
    id = id.slice(slashIndex + 1);
  }
  const atIndex = id.indexOf("@");
  if (atIndex >= 0) {
    id = id.slice(0, atIndex);
  }
  // Strip trailing YYYYMMDD or YYYY-MM-DD snapshot suffixes and -latest.
  id = id.replace(/(?:-\d{8}|-\d{4}-\d{2}-\d{2}|-latest)$/, "");
  return id;
}

function indexEntry(
  byVendorAndId: Map<string, ModelPricingEntry>,
  byId: Map<string, ModelPricingEntry>,
  entry: ModelPricingEntry,
): void {
  const normalized = normalizeModelPricingId(entry.id);
  const vendor = entry.vendor.toLowerCase();
  const keys = new Set([entry.id.toLowerCase(), normalized, normalized.replace(/\./g, "-")]);
  for (const key of keys) {
    byVendorAndId.set(`${vendor}:${key}`, entry);
    if (!byId.has(key)) {
      byId.set(key, entry);
    }
  }
}

export function buildPricingIndex(entries: readonly ModelPricingEntry[]): {
  readonly byVendorAndId: ReadonlyMap<string, ModelPricingEntry>;
  readonly byId: ReadonlyMap<string, ModelPricingEntry>;
} {
  const byVendorAndId = new Map<string, ModelPricingEntry>();
  const byId = new Map<string, ModelPricingEntry>();
  for (const entry of entries) {
    indexEntry(byVendorAndId, byId, entry);
  }
  return { byVendorAndId, byId };
}

const bundledIndex = buildPricingIndex(BUNDLED_MODEL_PRICING);

export function lookupBundledModelPricing(
  modelId: string,
  vendor?: string,
): ModelPricingEntry | undefined {
  return lookupFromIndex(bundledIndex.byVendorAndId, bundledIndex.byId, modelId, vendor);
}

export function lookupFromIndex(
  byVendorAndId: ReadonlyMap<string, ModelPricingEntry>,
  byId: ReadonlyMap<string, ModelPricingEntry>,
  modelId: string,
  vendor?: string,
): ModelPricingEntry | undefined {
  const raw = modelId.trim().toLowerCase();
  const normalized = normalizeModelPricingId(modelId);
  const candidates = [raw, normalized, normalized.replace(/\./g, "-")];
  const normalizedVendor = vendor?.trim().toLowerCase();

  if (normalizedVendor) {
    for (const candidate of candidates) {
      const match = byVendorAndId.get(`${normalizedVendor}:${candidate}`);
      if (match !== undefined) return match;
    }
  }
  for (const candidate of candidates) {
    const match = byId.get(candidate);
    if (match !== undefined) return match;
  }
  return undefined;
}

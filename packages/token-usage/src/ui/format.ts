import type {
  TokenUsageBucketGranularity,
  TokenUsageRecordFilter,
  TokenUsageTimeRange,
  TokenUsageTotals,
} from "../types.ts";

export type UsageTimeRangePreset = "24h" | "7d" | "30d" | "all";
export type UsageSortBasis = "cost" | "tokens" | "calls";
export type UsageChartLens = "cost" | "tokens";
export type TrendSplitBy = "none" | "provider" | "model" | "source";
export type BreakdownDimension = "models" | "providers" | "sources" | "sessions";

export interface UsageTrendSeries {
  readonly key: string;
  readonly label: string;
  readonly total: number;
  readonly values: readonly number[];
}

export interface BreakdownChildRow {
  readonly key: string;
  readonly label: string;
  readonly sublabel?: string;
  readonly totals: TokenUsageTotals;
}

export interface BreakdownRow {
  readonly key: string;
  readonly filterValue: string;
  readonly label: string;
  readonly sublabel?: string;
  readonly totals: TokenUsageTotals;
  readonly expandable: boolean;
  readonly children?: readonly BreakdownChildRow[];
  readonly loadingChildren?: boolean;
}

export type RequestsBaseFilter = Omit<
  TokenUsageRecordFilter,
  "limit" | "offset" | "order" | "cursor" | "search" | "statuses"
>;

export interface FormattedCostSummary {
  readonly text: string;
  readonly unpricedOnly: boolean;
  readonly hasUnpricedTail: boolean;
}

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  USD: "$",
  CNY: "¥",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
};

const CURRENCY_WEIGHTS: Readonly<Record<string, number>> = {
  USD: 1,
  EUR: 1.08,
  GBP: 1.27,
  CNY: 0.14,
  JPY: 0.0067,
};

export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 1000) return String(Math.round(value));
  if (value < 1_000_000) {
    const k = value / 1000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}K`;
  }
  if (value < 1_000_000_000) {
    return `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  }
  return `${(value / 1_000_000_000).toFixed(2).replace(/\.?0+$/, "")}B`;
}

export function formatExactTokens(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Math.round(value).toLocaleString("en-US");
}

export function formatCurrency(amount: number, currency: string): string {
  const code = currency.toUpperCase();
  const sym = CURRENCY_SYMBOLS[code] ?? "";
  const suffix = sym ? "" : ` ${code}`;
  let formatted: string;
  if (!Number.isFinite(amount) || amount === 0) {
    formatted = "0.00";
  } else if (Math.abs(amount) >= 100) {
    formatted = String(Math.round(amount));
  } else if (Math.abs(amount) >= 1) {
    formatted = amount.toFixed(2);
  } else if (Math.abs(amount) >= 0.001) {
    formatted = amount.toFixed(3);
  } else {
    formatted = amount.toPrecision(2);
  }
  return `${sym}${formatted}${suffix}`;
}

export function formatCostSummary(
  costByCurrency: Readonly<Record<string, number>>,
  unpricedCalls = 0,
): FormattedCostSummary {
  const entries = Object.entries(costByCurrency)
    .filter(([, amount]) => Number.isFinite(amount) && amount > 0)
    .sort((a, b) => b[1] - a[1]);

  if (entries.length === 0) {
    if (unpricedCalls > 0) {
      return { text: "unpriced", unpricedOnly: true, hasUnpricedTail: false };
    }
    return { text: "—", unpricedOnly: false, hasUnpricedTail: false };
  }

  return {
    text: entries.map(([currency, amount]) => formatCurrency(amount, currency)).join(" · "),
    unpricedOnly: false,
    hasUnpricedTail: unpricedCalls > 0,
  };
}

export function formatCostText(
  costByCurrency: Readonly<Record<string, number>>,
  unpricedCalls = 0,
): string {
  const summary = formatCostSummary(costByCurrency, unpricedCalls);
  return summary.hasUnpricedTail ? `${summary.text}+` : summary.text;
}

export function formatCacheHitRate(rate: number | undefined): string {
  if (rate === undefined || !Number.isFinite(rate)) return "—";
  if (rate <= 0) return "0%";
  if (rate >= 1) return "100%";
  const pct = rate * 100;
  if (pct < 0.01) return "0.01%";
  if (pct > 99.99) return "99.99%";
  return pct < 1 || pct > 99 ? `${pct.toFixed(2)}%` : `${Math.round(pct)}%`;
}

export function isLowCacheHit(
  totals: Pick<TokenUsageTotals, "calls" | "cacheHitRate">,
): boolean {
  return totals.calls >= 5 && totals.cacheHitRate !== undefined && totals.cacheHitRate < 0.5;
}

export function computeCostScore(costByCurrency: Readonly<Record<string, number>>): number {
  let sum = 0;
  for (const [currency, amount] of Object.entries(costByCurrency)) {
    if (!Number.isFinite(amount) || amount <= 0) continue;
    sum += amount * (CURRENCY_WEIGHTS[currency.toUpperCase()] ?? 1);
  }
  return sum;
}

export function computeTotalsScore(totals: TokenUsageTotals, basis: UsageSortBasis): number {
  if (basis === "calls") return totals.calls;
  if (basis === "tokens") return totals.processedTokens;
  return computeCostScore(totals.costByCurrency);
}

export function formatRequestTime(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatHeatmapDate(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatShortSessionId(sessionId: string): string {
  return sessionId.length > 12 ? sessionId.slice(0, 8) : sessionId;
}

export function getLocalTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function getTimeRangeBounds(
  range: UsageTimeRangePreset,
  now = Date.now(),
): TokenUsageTimeRange | undefined {
  if (range === "all") return undefined;
  const ms =
    range === "24h"
      ? 24 * 60 * 60 * 1000
      : range === "7d"
        ? 7 * 24 * 60 * 60 * 1000
        : 30 * 24 * 60 * 60 * 1000;
  return { from: now - ms, to: now };
}

export function getDayTimeRangeBounds(ymd: string): TokenUsageTimeRange {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return {};
  const start = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const end = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
  return { from: start, to: end };
}

export function getGranularityForRange(range: UsageTimeRangePreset): TokenUsageBucketGranularity {
  if (range === "24h") return "hour";
  if (range === "all") return "week";
  return "day";
}

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    const val = tokens / 1_000_000;
    return `${val >= 10 ? val.toFixed(1) : val.toFixed(2).replace(/\.?0+$/, "")}M`;
  }
  if (tokens >= 1_000) {
    const val = tokens / 1_000;
    return `${val >= 100 ? Math.round(val) : val.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return `${Math.round(tokens)}`;
}

export function formatCompactionTokenDetail(
  tokensBefore?: number,
  tokensAfter?: number,
  durationMs?: number,
): string | undefined {
  let tokens: string | undefined;
  if (tokensBefore !== undefined && tokensBefore > 0) {
    tokens =
      tokensAfter !== undefined && tokensAfter >= 0
        ? `${formatCompactTokens(tokensBefore)} → ${formatCompactTokens(tokensAfter)} tokens`
        : `from ${formatCompactTokens(tokensBefore)} tokens`;
  }
  const elapsed =
    durationMs !== undefined && durationMs > 0
      ? `in ${Math.max(1, Math.round(durationMs / 1000))}s`
      : undefined;
  if (tokens && elapsed) return `${tokens} ${elapsed}`;
  return tokens ?? elapsed;
}

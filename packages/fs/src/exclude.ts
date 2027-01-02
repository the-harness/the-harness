export interface CompiledExcludeRule {
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly regex: RegExp;
}

export function normalizeExcludePatterns(patterns?: readonly string[]): readonly string[] {
  if (!patterns || patterns.length === 0) return [];
  const normalized: string[] = [];
  for (const raw of patterns) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    normalized.push(trimmed);
  }
  return normalized;
}

export function excludeCacheKey(patterns?: readonly string[]): string {
  const normalized = normalizeExcludePatterns(patterns);
  return normalized.length === 0 ? "" : JSON.stringify(normalized);
}

export function compileExcludeRules(patterns?: readonly string[]): readonly CompiledExcludeRule[] {
  if (!patterns || patterns.length === 0) return [];
  const rules: CompiledExcludeRule[] = [];
  for (const raw of patterns) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const negated = trimmed.startsWith("!");
    let body = negated ? trimmed.slice(1) : trimmed;
    const dirOnly = body.endsWith("/");
    if (dirOnly) body = body.slice(0, -1);
    const anchored = body.startsWith("/");
    if (anchored) body = body.replace(/^\/+/, "");
    if (!body) continue;
    const escaped = body
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]");
    const regex = anchored
      ? new RegExp(`^${escaped}(/|$)`)
      : new RegExp(`(^|/)${escaped}(/|$)`);
    rules.push({ negated, dirOnly, regex });
  }
  return rules;
}

function matchesSingleCandidate(
  candidate: string,
  isDir: boolean,
  rules: readonly CompiledExcludeRule[],
): boolean {
  let excluded = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    if (rule.regex.test(candidate)) {
      excluded = !rule.negated;
    }
  }
  return excluded;
}

export function isRelativePathExcluded(
  relativePath: string,
  isDir: boolean,
  rules: readonly CompiledExcludeRule[],
): boolean {
  if (rules.length === 0 || !relativePath) return false;
  const parts = relativePath.split("/");
  for (let i = 1; i < parts.length; i += 1) {
    if (matchesSingleCandidate(parts.slice(0, i).join("/"), true, rules)) {
      return true;
    }
  }
  return matchesSingleCandidate(relativePath, isDir, rules);
}

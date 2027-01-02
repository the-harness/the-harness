import type { MatchRange, SearchMatchOptions, SearchSort } from "./types.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_SHA_RE = /^[0-9a-f]{16,}$/i;
const QUERY_HEX_OR_UUID_RE = /^(?:[0-9a-f]{7,}|[0-9a-f]{8}-[0-9a-f-]{4,})$/i;
const BASE64_BLOB_RE = /^[A-Za-z0-9+/=_-]{40,}$/;
const URL_RE = /^https?:\/\//i;
const WORD_CHAR_RE = /[A-Za-z0-9_]/;
const LOWER_ALPHA_RE = /[a-z]/;
const UPPER_ALPHA_RE = /[A-Z]/;

export function foldText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

export interface QueryClause {
  readonly text: string;
  readonly phrase: boolean;
}

export interface ParsedQueryBranch {
  readonly positive: readonly QueryClause[];
  readonly negative: readonly QueryClause[];
}

export interface ParsedSearchQuery {
  readonly branches: readonly ParsedQueryBranch[];
  readonly isBoolean: boolean;
}

export function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function scanQueryTokens(query: string): Array<{ raw: string; quoted: boolean }> {
  const tokens: Array<{ raw: string; quoted: boolean }> = [];
  const trimmed = query.trim();
  let i = 0;
  while (i < trimmed.length) {
    while (i < trimmed.length && /\s/.test(trimmed[i]!)) i++;
    if (i >= trimmed.length) break;

    if (trimmed[i] === "-" && trimmed[i + 1] === '"') {
      const close = trimmed.indexOf('"', i + 2);
      if (close !== -1) {
        const inner = trimmed.slice(i + 2, close).trim();
        if (inner) tokens.push({ raw: `-${inner}`, quoted: true });
        i = close + 1;
        continue;
      }
    }

    if (trimmed[i] === '"') {
      const close = trimmed.indexOf('"', i + 1);
      if (close !== -1) {
        const inner = trimmed.slice(i + 1, close).trim();
        if (inner) tokens.push({ raw: inner, quoted: true });
        i = close + 1;
        continue;
      }
    }

    let end = i;
    while (end < trimmed.length && !/\s/.test(trimmed[end]!)) end++;
    tokens.push({ raw: trimmed.slice(i, end), quoted: false });
    i = end;
  }
  return tokens;
}

export function parseSearchQuery(query: string): ParsedSearchQuery {
  const tokens = scanQueryTokens(query);
  const branches: Array<{ positive: QueryClause[]; negative: QueryClause[] }> = [
    { positive: [], negative: [] },
  ];
  let isBoolean = false;
  let nextNegated = false;

  for (const tok of tokens) {
    if (!tok.quoted && tok.raw === "OR") {
      if (branches[branches.length - 1]!.positive.length > 0) {
        branches.push({ positive: [], negative: [] });
        isBoolean = true;
      }
      nextNegated = false;
      continue;
    }
    if (!tok.quoted && tok.raw === "AND") {
      nextNegated = false;
      continue;
    }
    if (!tok.quoted && tok.raw === "NOT") {
      nextNegated = true;
      isBoolean = true;
      continue;
    }

    const current = branches[branches.length - 1]!;
    if (tok.quoted && tok.raw.startsWith("-")) {
      const inner = tok.raw.slice(1).trim();
      if (inner) {
        current.negative.push({ text: inner, phrase: true });
        isBoolean = true;
      }
      nextNegated = false;
      continue;
    }
    if (!tok.quoted && tok.raw.startsWith("-") && tok.raw.length > 1) {
      current.negative.push({ text: tok.raw.slice(1), phrase: false });
      isBoolean = true;
      nextNegated = false;
      continue;
    }
    if (nextNegated) {
      current.negative.push({ text: tok.raw, phrase: tok.quoted });
      isBoolean = true;
      nextNegated = false;
      continue;
    }
    if (tok.quoted) isBoolean = true;
    current.positive.push({ text: tok.raw, phrase: tok.quoted });
  }

  return {
    branches: branches.filter((b) => b.positive.length > 0),
    isBoolean,
  };
}

export function validateRegexPattern(pattern: string): string | null {
  if (!pattern) return null;
  try {
    new RegExp(pattern);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function extractRegexLiterals(pattern: string): string[] {
  if (!pattern) return [];
  const literals: string[] = [];
  let current = "";
  let inCharClass = false;
  let parenDepth = 0;

  const flush = () => {
    if (Array.from(current).length >= 3) literals.push(current);
    current = "";
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (!next) {
        flush();
        break;
      }
      i++;
      if ("dDwWsSbBpPxXuU0123456789k".includes(next)) {
        flush();
      } else {
        current += next;
      }
      continue;
    }

    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      continue;
    }

    if (ch === "[") {
      flush();
      inCharClass = true;
      continue;
    }

    if (ch === "|" && parenDepth === 0) {
      // Top-level alternation means no single literal is guaranteed in every match.
      return [];
    }

    if (ch === "(") {
      flush();
      parenDepth++;
      if (pattern[i + 1] === "?") {
        // Skip (?...) header markers like (?:, (?=, (?!, (?<=, (?<!
        i++;
        if (pattern[i + 1] === "<" && (pattern[i + 2] === "=" || pattern[i + 2] === "!")) {
          i += 2;
        } else if (pattern[i + 1] === ":" || pattern[i + 1] === "=" || pattern[i + 1] === "!") {
          i++;
        }
      }
      continue;
    }

    if (ch === ")") {
      flush();
      if (parenDepth > 0) parenDepth--;
      continue;
    }

    if (ch === "*" || ch === "?" || ch === "{") {
      const isOptional = ch === "*" || ch === "?" || pattern.slice(i).startsWith("{0");
      if (isOptional && current.length > 0) {
        current = current.slice(0, -1);
      }
      flush();
      if (ch === "{") {
        const closeIdx = pattern.indexOf("}", i);
        if (closeIdx !== -1) i = closeIdx;
      }
      continue;
    }

    if (ch === "+" || ch === "." || ch === "^" || ch === "$") {
      flush();
      continue;
    }

    if (parenDepth === 0) {
      current += ch;
    }
  }

  flush();
  return [...new Set(literals)].sort((a, b) => b.length - a.length).slice(0, 3);
}

function isWordBoundaryBefore(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1]!;
  const curr = text[index]!;
  if (!WORD_CHAR_RE.test(prev) || !WORD_CHAR_RE.test(curr)) return true;
  if (LOWER_ALPHA_RE.test(prev) && UPPER_ALPHA_RE.test(curr)) return true;
  return false;
}

function isWordBoundaryAfter(text: string, end: number): boolean {
  if (end >= text.length) return true;
  const prev = text[end - 1]!;
  const next = text[end]!;
  if (!WORD_CHAR_RE.test(prev) || !WORD_CHAR_RE.test(next)) return true;
  if (LOWER_ALPHA_RE.test(prev) && UPPER_ALPHA_RE.test(next)) return true;
  return false;
}

function classifyBoundaryTier(text: string, start: number, end: number): number {
  const before = isWordBoundaryBefore(text, start);
  const after = isWordBoundaryAfter(text, end);
  if (before && after) return 1.0;
  if (before) return 0.75;
  return 0.5;
}

function findTokenBounds(text: string, start: number, end: number): [number, number] {
  let tokStart = start;
  while (tokStart > 0 && !/\s/.test(text[tokStart - 1]!)) tokStart--;
  let tokEnd = end;
  while (tokEnd < text.length && !/\s/.test(text[tokEnd]!)) tokEnd++;
  return [tokStart, tokEnd];
}

function looksLikeHexOrUrlQuery(query: string): boolean {
  const trimmed = query.trim();
  return (
    QUERY_HEX_OR_UUID_RE.test(trimmed) ||
    trimmed.includes("://") ||
    trimmed.startsWith("data:")
  );
}

export function isNoisyMatch(text: string, start: number, end: number, query: string): boolean {
  if (looksLikeHexOrUrlQuery(query)) return false;

  const [tokStart, tokEnd] = findTokenBounds(text, start, end);
  const token = text.slice(tokStart, tokEnd);
  const stripped = token.replace(/^[("'\[{<]+|[)"'\]}>.,;:!?]+$/g, "");
  const eqIdx = stripped.indexOf("=");
  const valuePart =
    eqIdx !== -1 && start >= tokStart + eqIdx + 1 ? stripped.slice(eqIdx + 1) : stripped;

  if (UUID_RE.test(stripped) || UUID_RE.test(valuePart)) return true;
  if (HEX_SHA_RE.test(stripped) || HEX_SHA_RE.test(valuePart)) return true;
  if (
    stripped.startsWith("data:") ||
    BASE64_BLOB_RE.test(stripped) ||
    BASE64_BLOB_RE.test(valuePart)
  ) {
    return true;
  }

  if (URL_RE.test(stripped)) {
    const queryIdx = stripped.indexOf("?");
    const hashIdx = stripped.indexOf("#");
    const cutIdx =
      queryIdx === -1
        ? hashIdx
        : hashIdx === -1
          ? queryIdx
          : Math.min(queryIdx, hashIdx);
    const relStart = start - tokStart;
    if (cutIdx !== -1 && relStart >= cutIdx) {
      return true;
    }
    const pathPart = cutIdx === -1 ? stripped : stripped.slice(0, cutIdx);
    for (const segment of pathPart.split("/")) {
      const segIdx = stripped.indexOf(segment);
      if (
        segIdx !== -1 &&
        relStart >= segIdx &&
        start < tokStart + segIdx + segment.length &&
        (UUID_RE.test(segment) || HEX_SHA_RE.test(segment) || BASE64_BLOB_RE.test(segment))
      ) {
        return true;
      }
    }
  }

  return false;
}

function buildFoldedWithMap(text: string): { folded: string; toOrig: number[] } {
  const lower = text.toLowerCase();
  if (lower.length === text.length && text === text.normalize("NFKC")) {
    return { folded: lower, toOrig: [] };
  }
  let folded = "";
  const toOrig: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const charLen = cp > 0xffff ? 2 : 1;
    const slice = text.slice(i, i + charLen);
    const norm = slice.normalize("NFKC").toLowerCase();
    for (let j = 0; j < norm.length; j++) {
      folded += norm[j]!;
      toOrig.push(i);
    }
    i += charLen;
  }
  toOrig.push(text.length);
  return { folded, toOrig };
}

interface OccHit {
  readonly start: number;
  readonly end: number;
  readonly tier: number;
}

function findAllOccurrences(
  text: string,
  haystack: string,
  toOrig: number[],
  term: string,
  options: {
    readonly filterNoise: boolean;
    readonly matchCase: boolean;
    readonly wholeWord: boolean;
    readonly fullQuery: string;
  },
): OccHit[] {
  const needle = options.matchCase ? term : foldText(term);
  if (!needle) return [];
  const hits: OccHit[] = [];
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    const origStart = toOrig.length > 0 ? toOrig[idx]! : idx;
    const origEnd =
      toOrig.length > 0 ? (toOrig[idx + needle.length] ?? text.length) : idx + needle.length;
    const isWhole =
      isWordBoundaryBefore(text, origStart) && isWordBoundaryAfter(text, origEnd);
    if (
      (!options.wholeWord || isWhole) &&
      (!options.filterNoise || !isNoisyMatch(text, origStart, origEnd, options.fullQuery))
    ) {
      hits.push({
        start: origStart,
        end: origEnd,
        tier: classifyBoundaryTier(text, origStart, origEnd),
      });
    }
    pos = idx + Math.max(1, needle.length);
  }
  return hits;
}

function mergeRanges(ranges: MatchRange[]): MatchRange[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: MatchRange[] = [sorted[0]!];
  for (let i = 1; i < sorted.length; i++) {
    const curr = sorted[i]!;
    const last = merged[merged.length - 1]!;
    if (curr.start <= last.end) {
      merged[merged.length - 1] = {
        start: last.start,
        end: Math.max(last.end, curr.end),
      };
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function promoteBestRange(merged: MatchRange[], bestOcc: OccHit | undefined): MatchRange[] {
  if (!bestOcc || merged.length <= 1) return merged;
  const bestIdx = merged.findIndex((r) => bestOcc.start >= r.start && bestOcc.end <= r.end);
  if (bestIdx > 0) {
    const copy = [...merged];
    const [bestRange] = copy.splice(bestIdx, 1);
    copy.unshift(bestRange!);
    return copy;
  }
  return merged;
}

export interface LexicalMatchResult {
  readonly quality: number;
  readonly matchRanges: readonly MatchRange[];
}

export interface MatchLexicalOptions extends SearchMatchOptions {
  readonly filterNoise?: boolean;
  readonly mode?: "and" | "or";
}

function matchRegex(
  text: string,
  pattern: string,
  options: { readonly matchCase: boolean; readonly wholeWord: boolean },
): LexicalMatchResult | null {
  let re: RegExp;
  try {
    re = new RegExp(pattern, options.matchCase ? "g" : "gi");
  } catch {
    return null;
  }

  const hits: OccHit[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    const start = match.index;
    const end = start + match[0].length;
    if (
      options.wholeWord &&
      (!isWordBoundaryBefore(text, start) || !isWordBoundaryAfter(text, end))
    ) {
      continue;
    }
    hits.push({ start, end, tier: classifyBoundaryTier(text, start, end) });
    if (hits.length >= 16) break;
  }

  if (hits.length === 0) return null;
  let bestOcc = hits[0]!;
  for (const hit of hits) {
    if (hit.tier > bestOcc.tier) bestOcc = hit;
  }
  const merged = promoteBestRange(
    mergeRanges(hits.slice(0, 8).map((h) => ({ start: h.start, end: h.end }))),
    bestOcc,
  );
  return { quality: bestOcc.tier, matchRanges: merged };
}

export function matchLexical(
  text: string,
  query: string,
  options?: MatchLexicalOptions,
): LexicalMatchResult | null {
  const trimmed = query.trim();
  if (!trimmed || !text) return null;

  const matchCase = options?.matchCase ?? false;
  const wholeWord = options?.wholeWord ?? false;

  if (options?.regex) {
    return matchRegex(text, query, { matchCase, wholeWord });
  }

  const filterNoise = options?.filterNoise ?? true;
  const parsed = parseSearchQuery(trimmed);
  if (parsed.branches.length === 0) return null;

  const { folded, toOrig } = matchCase
    ? { folded: text, toOrig: [] as number[] }
    : buildFoldedWithMap(text);

  const occOpts = { filterNoise, matchCase, wholeWord, fullQuery: trimmed };

  if (options?.mode === "or" && parsed.branches.length === 1 && !parsed.isBoolean) {
    const terms = parsed.branches[0]!.positive;
    if (terms.length > 1) {
      let bestMatch: LexicalMatchResult | null = null;
      for (const term of terms) {
        const res = matchBranch(text, folded, toOrig, { positive: [term], negative: [] }, occOpts);
        if (res && (!bestMatch || res.quality > bestMatch.quality)) {
          bestMatch = res;
        }
      }
      return bestMatch;
    }
  }

  if (!parsed.isBoolean && parsed.branches.length === 1 && parsed.branches[0]!.positive.length > 1) {
    const phraseHits = findAllOccurrences(text, folded, toOrig, trimmed, occOpts);
    if (phraseHits.length > 0) {
      let best = phraseHits[0]!;
      for (const hit of phraseHits) {
        if (hit.tier > best.tier) best = hit;
      }
      return {
        quality: Math.min(1.2, best.tier + 0.15),
        matchRanges: promoteBestRange(
          phraseHits.slice(0, 8).map((h) => ({ start: h.start, end: h.end })),
          best,
        ),
      };
    }
  }

  let bestResult: LexicalMatchResult | null = null;
  for (const branch of parsed.branches) {
    const result = matchBranch(text, folded, toOrig, branch, occOpts);
    if (result && (!bestResult || result.quality > bestResult.quality)) {
      bestResult = result;
    }
  }
  return bestResult;
}

function matchBranch(
  text: string,
  folded: string,
  toOrig: number[],
  branch: ParsedQueryBranch,
  occOpts: {
    readonly filterNoise: boolean;
    readonly matchCase: boolean;
    readonly wholeWord: boolean;
    readonly fullQuery: string;
  },
): LexicalMatchResult | null {
  for (const neg of branch.negative) {
    const negHits = findAllOccurrences(text, folded, toOrig, neg.text, {
      ...occOpts,
      filterNoise: false,
    });
    if (negHits.length > 0) return null;
  }

  let totalTier = 0;
  let bestOcc: OccHit | undefined;
  const selectedRanges: MatchRange[] = [];

  for (const clause of branch.positive) {
    const occs = findAllOccurrences(text, folded, toOrig, clause.text, occOpts);
    if (occs.length === 0) return null;
    let best = occs[0]!;
    for (const occ of occs) {
      if (occ.tier > best.tier) best = occ;
    }
    if (!bestOcc || best.tier > bestOcc.tier) bestOcc = best;
    totalTier += clause.phrase ? Math.min(1.2, best.tier + 0.15) : best.tier;
    selectedRanges.push({ start: best.start, end: best.end });
    for (const occ of occs.slice(0, 4)) {
      selectedRanges.push({ start: occ.start, end: occ.end });
    }
  }

  const merged = promoteBestRange(mergeRanges(selectedRanges), bestOcc);
  return {
    quality: totalTier / branch.positive.length,
    matchRanges: merged,
  };
}

export function matchTitle(
  title: string,
  query: string,
  options?: SearchMatchOptions,
): LexicalMatchResult | null {
  const lexical = matchLexical(title, query, { filterNoise: false, ...options });
  if (lexical) {
    if (!options?.regex) {
      const cmpTitle = options?.matchCase ? title.trim() : foldText(title.trim());
      const cmpQuery = options?.matchCase ? query.trim() : foldText(query.trim());
      if (cmpTitle === cmpQuery) {
        return { quality: 1.5, matchRanges: lexical.matchRanges };
      }
      if (cmpTitle.startsWith(cmpQuery)) {
        return { quality: Math.max(lexical.quality, 1.2), matchRanges: lexical.matchRanges };
      }
    }
    return lexical;
  }

  if (options?.regex || options?.wholeWord || options?.matchCase) return null;

  const trimmed = query.trim();
  if (!trimmed || !title || /\s/.test(trimmed)) return null;

  const { folded, toOrig } = buildFoldedWithMap(title);
  const needle = foldText(trimmed);
  if (needle.length < 2 || needle.length > folded.length) return null;

  const matchedOrigIndices: number[] = [];
  let qi = 0;
  for (let ti = 0; ti < folded.length && qi < needle.length; ti++) {
    if (folded[ti] === needle[qi]) {
      matchedOrigIndices.push(toOrig.length > 0 ? toOrig[ti]! : ti);
      qi++;
    }
  }
  if (qi < needle.length) return null;

  const rawRanges: MatchRange[] = matchedOrigIndices.map((idx) => ({
    start: idx,
    end: idx + 1,
  }));
  const span = matchedOrigIndices[matchedOrigIndices.length - 1]! - matchedOrigIndices[0]! + 1;
  const compactness = needle.length / span;
  if (compactness < 0.25) return null;
  return {
    quality: 0.25 + 0.2 * compactness,
    matchRanges: mergeRanges(rawRanges),
  };
}

export function extractSnippet(
  text: string,
  ranges: readonly MatchRange[],
  maxLength = 160,
): { readonly snippet: string; readonly matchRanges: readonly MatchRange[] } {
  if (text.length <= maxLength || ranges.length === 0) {
    return {
      snippet: text.slice(0, maxLength) + (text.length > maxLength ? "…" : ""),
      matchRanges: ranges.filter((r) => r.end <= maxLength),
    };
  }

  const first = ranges[0]!;
  const matchLen = first.end - first.start;
  const leadContext = Math.min(20, Math.max(10, Math.floor((maxLength - matchLen) * 0.2)));
  let winStart = Math.max(0, first.start - leadContext);
  let winEnd = Math.min(text.length, winStart + maxLength);
  if (winEnd === text.length) {
    winStart = Math.max(0, winEnd - maxLength);
  }

  if (winStart > 0) {
    const space = text.indexOf(" ", winStart);
    if (space !== -1 && space - winStart <= 12 && space + 1 < first.start) {
      winStart = space + 1;
    }
  }
  if (winEnd < text.length) {
    const space = text.lastIndexOf(" ", winEnd);
    if (space !== -1 && winEnd - space <= 12 && space > first.end) {
      winEnd = space;
    }
  }

  const prefix = winStart > 0 ? "…" : "";
  const suffix = winEnd < text.length ? "…" : "";
  const body = text.slice(winStart, winEnd);
  const offset = prefix.length - winStart;

  const shifted: MatchRange[] = [];
  for (const r of ranges) {
    if (r.end <= winStart || r.start >= winEnd) continue;
    shifted.push({
      start: Math.max(winStart, r.start) + offset,
      end: Math.min(winEnd, r.end) + offset,
    });
  }

  return {
    snippet: prefix + body + suffix,
    matchRanges: shifted,
  };
}

export function computeSearchScore(
  quality: number,
  timestamp: number,
  now: number,
  sort?: SearchSort,
): number {
  if (sort?.mode === "recency") return timestamp;
  if (sort?.mode === "relevance") return quality;

  const qualityWeight = sort?.qualityWeight ?? 0.7;
  const recencyWeight = sort?.recencyWeight ?? 0.3;
  const halfLifeDays = sort?.halfLifeDays ?? 14;
  const ageDays = Math.max(0, (now - timestamp) / (1000 * 60 * 60 * 24));
  const recency = Math.exp((-Math.LN2 * ageDays) / Math.max(0.1, halfLifeDays));
  const totalWeight = qualityWeight + recencyWeight;
  if (totalWeight <= 0) return quality;
  return (quality * (qualityWeight + recencyWeight * recency)) / totalWeight;
}

const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const CJK_ONLY_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;

export function isCjk(text: string): boolean {
  return CJK_ONLY_RE.test(foldText(text));
}

export function extractCjkRuns(text: string): string[] {
  const folded = foldText(text);
  const runs: string[] = [];
  for (const match of folded.matchAll(CJK_RUN_RE)) {
    runs.push(match[0]);
  }
  return runs;
}

/**
 * Space-separated CJK grams of folded text: each adjacent pair in a CJK run,
 * plus the run's trailing character alone so 1-char suffix queries match via prefix.
 */
export function extractCjkGrams(text: string): string {
  const grams: string[] = [];
  for (const run of extractCjkRuns(text)) {
    const points = Array.from(run);
    for (let i = 0; i + 1 < points.length; i++) {
      grams.push(`${points[i]!}${points[i + 1]!}`);
    }
    grams.push(points[points.length - 1]!);
  }
  return grams.join(" ");
}

import { describe, expect, it } from "vite-plus/test";
import {
  computeSearchScore,
  extractCjkGrams,
  extractRegexLiterals,
  extractSnippet,
  foldText,
  isCjk,
  isNoisyMatch,
  matchLexical,
  matchTitle,
  validateRegexPattern,
} from "../../packages/session-search/src/match.ts";
import {
  buildCjkMatchQuery,
  buildFtsMatchQuery,
} from "../../packages/session-search/src/service.ts";

describe("session-search pure matching", () => {
  it("folds Unicode NFKC and ASCII case", () => {
    expect(foldText("Ｈｅｌｌｏ　World")).toBe("hello world");
  });

  it("ranks whole word > prefix > substring", () => {
    const whole = matchLexical("fix auth bug now", "auth");
    const prefix = matchLexical("fix authenticate bug now", "auth");
    const sub = matchLexical("fix oauth2 bug now", "auth");

    expect(whole).not.toBeNull();
    expect(prefix).not.toBeNull();
    expect(sub).not.toBeNull();
    expect(whole!.quality).toBeGreaterThan(prefix!.quality);
    expect(prefix!.quality).toBeGreaterThan(sub!.quality);
  });

  it("rejects UUID, long hex SHA, base64, and URL query noise", () => {
    const uuidText = "id=550e8400-e29b-41d4-a716-446655440000";
    expect(matchLexical(uuidText, "4466")).toBeNull();

    const shaText = "commit 8f3a91c0d4e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9 landed";
    expect(matchLexical(shaText, "d4e5")).toBeNull();
    // Explicit hex prefix query >= 7 chars is allowed.
    expect(matchLexical(shaText, "8f3a91c0")).not.toBeNull();

    const urlQuery = "see https://example.com/docs?token=abc123def456&ref=main";
    expect(matchLexical(urlQuery, "abc123")).toBeNull();
    expect(matchLexical(urlQuery, "example.com")).not.toBeNull();
  });

  it("checks noisy match helper directly", () => {
    const text = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4";
    expect(isNoisyMatch(text, 22, 26, "iVBO")).toBe(true);
  });

  it("supports multi-term AND matching and contiguous phrase bonus", () => {
    const phrase = matchLexical("use session search here", "session search");
    const split = matchLexical("use session for fast search here", "session search");
    const missing = matchLexical("use session only", "session search");

    expect(phrase).not.toBeNull();
    expect(split).not.toBeNull();
    expect(missing).toBeNull();
    expect(phrase!.quality).toBeGreaterThan(split!.quality);
  });

  it("supports fuzzy subsequence fallback on titles", () => {
    const fuzzy = matchTitle("SessionSearchService", "sss");
    expect(fuzzy).not.toBeNull();
    expect(fuzzy!.matchRanges.length).toBeGreaterThan(0);
    expect(matchTitle("SessionSearchService", "xyz")).toBeNull();
  });

  it("extracts snippets with accurate relative matchRanges", () => {
    const text =
      "A".repeat(80) + " needle_token " + "B".repeat(120);
    const matched = matchLexical(text, "needle_token");
    expect(matched).not.toBeNull();
    const { snippet, matchRanges } = extractSnippet(text, matched!.matchRanges, 60);
    expect(snippet.length).toBeLessThanOrEqual(64);
    expect(matchRanges).toHaveLength(1);
    const range = matchRanges[0]!;
    expect(snippet.slice(range.start, range.end)).toBe("needle_token");
  });

  it("supports hybrid, recency, and relevance sort modes", () => {
    const now = 1_000_000_000_000;
    const recent = now - 1_000;
    const old = now - 30 * 24 * 60 * 60 * 1000;

    expect(computeSearchScore(0.5, recent, now, { mode: "recency" })).toBeGreaterThan(
      computeSearchScore(1.0, old, now, { mode: "recency" }),
    );
    expect(computeSearchScore(1.0, old, now, { mode: "relevance" })).toBeGreaterThan(
      computeSearchScore(0.5, recent, now, { mode: "relevance" }),
    );
    expect(computeSearchScore(1.0, recent, now, { mode: "hybrid" })).toBeGreaterThan(
      computeSearchScore(1.0, old, now, { mode: "hybrid" }),
    );
  });

  it("supports boolean OR, negation (-term / NOT), quoted phrases, and OR fallback mode", () => {
    expect(matchLexical("use oauth2 token", "saml OR oauth2")).not.toBeNull();
    expect(matchLexical("use saml token", "saml OR oauth2")).not.toBeNull();
    expect(matchLexical("use jwt token", "saml OR oauth2")).toBeNull();

    expect(matchLexical("real auth handler", "auth -mock")).not.toBeNull();
    expect(matchLexical("mock auth handler", "auth -mock")).toBeNull();
    expect(matchLexical("mock auth handler", "auth NOT mock")).toBeNull();

    expect(matchLexical("exact auth fix here", '"auth fix"')).not.toBeNull();
    expect(matchLexical("auth and fix here", '"auth fix"')).toBeNull();

    expect(matchLexical("only alpha here", "alpha beta", { mode: "and" })).toBeNull();
    expect(matchLexical("only alpha here", "alpha beta", { mode: "or" })).not.toBeNull();
  });

  it("supports matchCase and wholeWord in matchLexical and matchTitle", () => {
    expect(matchLexical("Hello hello", "Hello", { matchCase: true })?.matchRanges).toEqual([
      { start: 0, end: 5 },
    ]);
    expect(matchLexical("hello world", "Hello", { matchCase: true })).toBeNull();

    expect(matchLexical("this is hi there", "hi", { wholeWord: true })?.matchRanges).toEqual([
      { start: 8, end: 10 },
    ]);
    expect(matchLexical("this is high", "hi", { wholeWord: true })).toBeNull();

    expect(matchTitle("SessionSearch", "Search", { matchCase: true })).not.toBeNull();
    expect(matchTitle("SessionSearch", "search", { matchCase: true })).toBeNull();
    expect(matchTitle("hi-agent", "hi", { wholeWord: true })).not.toBeNull();
    expect(matchTitle("this-agent", "hi", { wholeWord: true })).toBeNull();
  });

  it("supports regex matching, literal extraction, and validation", () => {
    expect(validateRegexPattern("foo\\d+")).toBeNull();
    expect(validateRegexPattern("[unclosed")).toBeDefined();

    expect(extractRegexLiterals("foo\\d+bar_baz")).toEqual(["bar_baz", "foo"]);
    expect(extractRegexLiterals("(foo|bar)baz")).toEqual(["baz"]);
    expect(extractRegexLiterals("foo|bar")).toEqual([]);
    expect(extractRegexLiterals("ab?c")).toEqual([]);

    const matched = matchLexical("err-42 and ERR-99", "err-\\d+", { regex: true });
    expect(matched?.matchRanges).toEqual([
      { start: 0, end: 6 },
      { start: 11, end: 17 },
    ]);

    const cased = matchLexical("err-42 and ERR-99", "ERR-\\d+", {
      regex: true,
      matchCase: true,
    });
    expect(cased?.matchRanges).toEqual([{ start: 11, end: 17 }]);

    const whole = matchLexical("foo1 foo bar", "foo\\d?", {
      regex: true,
      wholeWord: true,
    });
    expect(whole?.matchRanges).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 8 },
    ]);

    // Zero-length regex match does not hang or produce empty range.
    expect(matchLexical("abc", "a*", { regex: true })?.matchRanges).toEqual([
      { start: 0, end: 1 },
    ]);
    expect(matchLexical("abc", "^", { regex: true })).toBeNull();
  });

  it("extracts CJK bigrams and builds contentless trigram and CJK FTS5 queries", () => {
    expect(isCjk("\u641c\u7d22")).toBe(true);
    expect(isCjk("\u641c\u7d22a")).toBe(false);
    expect(extractCjkGrams("\u4f1a\u8bdd\u641c\u7d22 hello \u4f60")).toBe("\u4f1a\u8bdd \u8bdd\u641c \u641c\u7d22 \u7d22 \u4f60");
    expect(extractCjkGrams("hello world")).toBe("");

    expect(buildFtsMatchQuery("hello")).toBe('("hel" AND "ell" AND "llo")');
    expect(buildFtsMatchQuery("hi")).toBeNull();
    expect(buildFtsMatchQuery("\u641c\u7d22")).toBeNull();

    expect(buildCjkMatchQuery("\u641c")).toBe('"\u641c"*');
    expect(buildCjkMatchQuery("\u641c\u7d22")).toBe('"\u641c\u7d22"');
    expect(buildCjkMatchQuery("\u641c\u7d22 \u62a5\u9519")).toBe('"\u641c\u7d22" AND "\u62a5\u9519"');
    expect(buildCjkMatchQuery("\u641c\u7d22 -\u6d4b\u8bd5")).toBe('"\u641c\u7d22" NOT "\u6d4b\u8bd5"');
    expect(buildCjkMatchQuery("\u641c\u7d22 OR \u4f1a\u8bdd\u641c\u7d22")).toBe('("\u641c\u7d22") OR (("\u4f1a\u8bdd" AND "\u8bdd\u641c" AND "\u641c\u7d22"))');
    expect(buildCjkMatchQuery("ts")).toBeNull();
  });
});

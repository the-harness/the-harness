import { canonicalizeKeybinding, formatKeybinding } from "./keys.ts";
import type { ResolvedKeybinding } from "./service.ts";

const SOURCE_RE = /@source:\s*(user|default|system)\b/i;
const COMMAND_RE = /@command:\s*(\S+)/i;
const KEYBINDING_RE = /@keybinding:\s*(?:"((?:\\.|[^"\\])+)"|(\S+))/i;
const QUOTED_RE = /"((?:\\.|[^"\\])+)"/g;

function unescapeKeySpec(value: string): string {
  return value.replace(/\\(["\\])/g, "$1");
}

function matchesKeySpec(item: ResolvedKeybinding, queryKey: string): boolean {
  if (!item.key) return false;
  const trimmed = queryKey.trim();
  if (!trimmed) return true;
  if (canonicalizeKeybinding(item.key) === canonicalizeKeybinding(trimmed)) return true;
  if (item.formatted.toLowerCase() === trimmed.toLowerCase()) return true;
  return formatKeybinding(trimmed).toLowerCase() === item.formatted.toLowerCase();
}

export function filterAndSortKeybindings(
  items: readonly ResolvedKeybinding[],
  rawQuery: string,
  sortByPrecedence: boolean,
): readonly ResolvedKeybinding[] {
  let query = rawQuery.trim();
  let result = items;

  const sourceMatch = SOURCE_RE.exec(query);
  if (sourceMatch) {
    const src = sourceMatch[1]!.toLowerCase();
    result = result.filter((item) => (src === "user" ? item.isCustomized : !item.isCustomized));
    query = query.replace(SOURCE_RE, "").trim();
  }

  const commandMatch = COMMAND_RE.exec(query);
  if (commandMatch) {
    const cmd = commandMatch[1]!.toLowerCase();
    result = result.filter((item) => item.id.toLowerCase().includes(cmd));
    query = query.replace(COMMAND_RE, "").trim();
  }

  const kbMatch = KEYBINDING_RE.exec(query);
  if (kbMatch) {
    const keySpec = unescapeKeySpec(kbMatch[1] ?? kbMatch[2] ?? "").trim();
    result = result.filter((item) => matchesKeySpec(item, keySpec));
    query = query.replace(KEYBINDING_RE, "").trim();
  }

  const quotedMatches: string[] = [];
  query = query
    .replace(QUOTED_RE, (_, inner: string) => {
      if (inner.trim()) quotedMatches.push(unescapeKeySpec(inner.trim()));
      return "";
    })
    .trim();

  for (const qk of quotedMatches) {
    result = result.filter((item) => matchesKeySpec(item, qk));
  }

  if (query) {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    result = result.filter((item) => {
      const source = item.isCustomized ? "user" : "system";
      const haystack = `${item.category ?? ""} ${item.label} ${item.id} ${item.formatted} ${item.key} ${source}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }

  if (sortByPrecedence) {
    return [...result].sort((a, b) => Number(b.isCustomized) - Number(a.isCustomized));
  }

  return result;
}

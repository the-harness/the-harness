import { FunctionToolDeclaration, type ToolDeclaration } from "@harness/llm";
import { normalizeJsToolName } from "./schema.ts";

export const TOOL_SEARCH_TOOL_NAME = "tool_search";
export const TOOL_SEARCH_DEFAULT_LIMIT = 8;

export interface SearchableToolEntry<T> {
  readonly name: string;
  readonly declaration: ToolDeclaration;
  readonly value: T;
}

const TOKEN_RE = /[A-Z]?[a-z]+|[A-Z]+(?![a-z])|[0-9]+/g;

function tokenize(text: string): string[] {
  const matches = text.match(TOKEN_RE);
  return matches ? matches.map((token) => token.toLowerCase()) : [];
}

function extractParameterText(parameters: Record<string, unknown>): string {
  const properties = parameters.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return "";
  const parts: string[] = [];
  for (const [key, schema] of Object.entries(properties as Record<string, unknown>)) {
    parts.push(key);
    if (schema && typeof schema === "object" && "description" in schema) {
      const desc = (schema as { description?: unknown }).description;
      if (typeof desc === "string" && desc.length > 0) parts.push(desc);
    }
  }
  return parts.join(" ");
}

function buildSearchText(name: string, declaration: ToolDeclaration): string {
  const parts = [name, normalizeJsToolName(name), declaration.description];
  if (declaration instanceof FunctionToolDeclaration) {
    parts.push(extractParameterText(declaration.parameters));
  }
  return parts.filter(Boolean).join(" ");
}

export function searchToolsBm25<T>(
  entries: readonly SearchableToolEntry<T>[],
  query: string,
  limit = TOOL_SEARCH_DEFAULT_LIMIT,
): readonly SearchableToolEntry<T>[] {
  const queryTokens = [...new Set(tokenize(query))];
  if (queryTokens.length === 0 || entries.length === 0 || limit <= 0) return [];

  const docs = entries.map((entry) => {
    const tokens = tokenize(buildSearchText(entry.name, entry.declaration));
    const tf = new Map<string, number>();
    for (const token of tokens) {
      tf.set(token, (tf.get(token) ?? 0) + 1);
    }
    return { entry, length: tokens.length, tf };
  });

  const avgdl = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const term of queryTokens) {
    let count = 0;
    for (const doc of docs) {
      if (doc.tf.has(term)) count++;
    }
    df.set(term, count);
  }

  const k1 = 1.2;
  const b = 0.75;
  const totalDocs = docs.length;

  const scored = docs
    .map((doc) => {
      let score = 0;
      for (const term of queryTokens) {
        const termFreq = doc.tf.get(term) ?? 0;
        if (termFreq === 0) continue;
        const docFreq = df.get(term) ?? 0;
        const idf = Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
        const denom = termFreq + k1 * (1 - b + b * (doc.length / avgdl));
        score += idf * ((termFreq * (k1 + 1)) / denom);
      }
      return { entry: doc.entry, score };
    })
    .filter((item) => item.score > 0);

  scored.sort((a, bItem) => {
    if (bItem.score !== a.score) return bItem.score - a.score;
    return a.entry.name.localeCompare(bItem.entry.name);
  });

  return scored.slice(0, limit).map((item) => item.entry);
}

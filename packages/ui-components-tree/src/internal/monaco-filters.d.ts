declare module "monaco-editor/esm/vs/base/common/filters.js" {
  type Match = { start: number; end: number };
  export function matchesFuzzy2(pattern: string, word: string): Match[] | null;
  export function matchesContiguousSubString(pattern: string, word: string): Match[] | null;
}

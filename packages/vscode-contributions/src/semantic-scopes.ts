import type * as monaco from "monaco-editor";
import { Color } from "monaco-editor/esm/vs/base/common/color.js";
import { TokenMetadata } from "monaco-editor/esm/vs/editor/common/encodedTokenAttributes.js";
import { TokenTheme } from "monaco-editor/esm/vs/editor/common/languages/supports/tokenization.js";

export type SemanticTokenScopeContribution = {
  language?: string;
  scopes: Record<string, string[]>;
};
type ScopeMapping = {
  language?: string;
  type: string;
  modifiers: string[];
  alias: string;
};
type ThemeRule = monaco.editor.ITokenThemeRule;
let activeScopes: { owner: object; mappings: ScopeMapping[] } | undefined;

export function setSemanticTokenScopes(
  owner: object,
  contributions: readonly SemanticTokenScopeContribution[],
  tokenColors: { scope?: string | string[]; settings: Omit<ThemeRule, "token"> }[],
  prefix: string,
  superTypes?: ReadonlyMap<string, string>,
): ThemeRule[] {
  // Compound TextMate selectors stay with the grammar theme; this bridge matches single scopes.
  const singleScope = /^[\w-]+(?:\.[\w-]+)*$/;
  const scopeRules = tokenColors.flatMap(({ scope, settings }) =>
    (Array.isArray(scope) ? scope : (scope ?? "").split(","))
      .map((token) => token.trim())
      .filter((token) => singleScope.test(token))
      .map((token) => ({
        token,
        foreground: settings.foreground
          ? Color.Format.CSS.parseHex(settings.foreground)?.toString()
          : undefined,
        fontStyle: settings.fontStyle,
      })),
  );
  const theme = TokenTheme.createFromRawTokenTheme(scopeRules, []);
  const colors = theme.getColorMap();
  const rules: ThemeRule[] = [];
  const mappings: ScopeMapping[] = [];
  for (const contribution of contributions) {
    for (const [selector, scopes] of Object.entries(contribution.scopes)) {
      const [type, ...modifiers] = selector.split(".");
      if (!type || !/^(?:[\w-]+|\*)(?:\.[\w-]+)*$/.test(selector)) continue;
      for (const scope of scopes) {
        if (!singleScope.test(scope)) continue;
        const matches = scopeRules.filter(
          (rule) => scope === rule.token || scope.startsWith(rule.token + "."),
        );
        const hasForeground = matches.some((rule) => typeof rule.foreground === "string");
        const hasFontStyle = matches.some((rule) => typeof rule.fontStyle === "string");
        if (!hasForeground && !hasFontStyle) continue;
        const metadata = theme.match(0, scope);
        const fontStyle = TokenMetadata.getFontStyle(metadata);
        const alias = `${prefix}-semantic-${mappings.length}`;
        rules.push({
          token: alias,
          foreground: hasForeground
            ? colors[TokenMetadata.getForeground(metadata)]!.toString()
            : undefined,
          fontStyle: hasFontStyle
            ? ["italic", "bold", "underline", "strikethrough"]
                .filter((_, index) => fontStyle & (1 << index))
                .join(" ")
            : undefined,
        });
        mappings.push({ language: contribution.language, type, modifiers, alias });
        if (superTypes) {
          for (const [subType, parent] of superTypes) {
            if (parent === type) {
              mappings.push({ language: contribution.language, type: subType, modifiers, alias });
            }
          }
        }
        break;
      }
    }
  }
  activeScopes = { owner, mappings };
  return rules;
}

export function clearSemanticTokenScopes(owner: object): void {
  if (activeScopes?.owner === owner) activeScopes = undefined;
}

export function adaptSemanticTokenLegend(source: monaco.languages.SemanticTokensLegend) {
  const legend = { tokenTypes: [...source.tokenTypes], tokenModifiers: [...source.tokenModifiers] };
  const aliases = new Map<string, number>();
  return {
    legend,
    convert(data: readonly number[] | Uint32Array, language: string): Uint32Array {
      const result = Uint32Array.from(data);
      for (let offset = 0; offset + 4 < result.length; offset += 5) {
        const type = source.tokenTypes[result[offset + 3]!];
        const modifierSet = result[offset + 4]!;
        let selected: ScopeMapping | undefined;
        let bestScore = -1;
        for (const mapping of activeScopes?.mappings ?? []) {
          if (mapping.language && mapping.language !== language) continue;
          if (mapping.type !== "*" && mapping.type !== type) continue;
          if (
            !mapping.modifiers.every((modifier) => {
              const index = source.tokenModifiers.indexOf(modifier);
              return index >= 0 && (modifierSet & (1 << index)) !== 0;
            })
          ) continue;
          const score = mapping.modifiers.length * 100 +
            (mapping.type === "*" ? 0 : 10) + (mapping.language ? 1 : 0);
          if (score >= bestScore) {
            selected = mapping;
            bestScore = score;
          }
        }
        if (!selected) continue;
        let index = aliases.get(selected.alias);
        if (index === undefined) {
          index = legend.tokenTypes.push(selected.alias) - 1;
          aliases.set(selected.alias, index);
        }
        result[offset + 3] = index;
      }
      return result;
    },
  };
}

export function applySemanticTokenEdits(
  previous: Uint32Array,
  edits: readonly { start: number; deleteCount: number; data?: readonly number[] | Uint32Array }[],
): Uint32Array {
  const length = edits.reduce(
    (length, edit) => length + (edit.data?.length ?? 0) - edit.deleteCount,
    previous.length,
  );
  const result = new Uint32Array(length);
  let sourceOffset = 0;
  let targetOffset = 0;
  // Delta offsets all refer to the previous array; the protocol permits unsorted edits.
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    const unchanged = previous.subarray(sourceOffset, edit.start);
    result.set(unchanged, targetOffset);
    targetOffset += unchanged.length;
    if (edit.data) {
      result.set(edit.data, targetOffset);
      targetOffset += edit.data.length;
    }
    sourceOffset = edit.start + edit.deleteCount;
  }
  result.set(previous.subarray(sourceOffset), targetOffset);
  return result;
}

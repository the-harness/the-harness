export type RewriteMode = 'inline-ic' | 'static-only' | 'helper-fn';

export interface RewriteJsOptions {
  readonly mode?: RewriteMode;
  readonly isModule?: boolean;
  readonly rewriteSpecifier?: (specifier: string) => string;
}

export interface RewriteJsStats {
  totalMemberExpr: number;
  rewrittenStatic: number;
  prunedComputed: number;
  rewrittenComputed: number;
  parseMs: number;
  transformMs: number;
}

export interface RewriteJsResult {
  readonly code: string;
  readonly stats: RewriteJsStats;
}

export interface AstRuntimeOptions {
  readonly window: Record<string, unknown>;
  readonly document?: Record<string, unknown>;
  readonly virtualLocation?: Record<string, unknown>;
  readonly virtualTop?: unknown;
  readonly onLocationSet?: (val: unknown) => void;
  readonly rewriteCode?: (code: string) => string;
  readonly rewriteImport?: (specifier: unknown) => unknown;
  readonly rewriteImportMetaUrl?: (url: string) => string;
}

export interface JsRewriteCacheOptions {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
  readonly helperFnThresholdBytes?: number;
  readonly helperFnThresholdComputed?: number;
}

export interface JsRewriteCache {
  rewrite(code: string, options?: RewriteJsOptions & { readonly url?: string }): string;
  clear(): void;
}

export interface EstreeNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

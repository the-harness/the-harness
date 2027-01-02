```ts
// @harness/browser-ast
type RewriteMode = 'inline-ic' | 'static-only' | 'helper-fn';

interface RewriteJsOptions {
  readonly mode?: RewriteMode; // default: 'inline-ic'
  readonly isModule?: boolean; // auto-detects script vs ESM when omitted
  readonly rewriteSpecifier?: (specifier: string) => string; // rewrites static ESM import/export specifiers
}

interface RewriteJsStats {
  totalMemberExpr: number;
  rewrittenStatic: number;
  prunedComputed: number;
  rewrittenComputed: number;
  parseMs: number;
  transformMs: number;
}

interface RewriteJsResult {
  readonly code: string;
  readonly stats: RewriteJsStats;
}

interface JsRewriteCacheOptions {
  readonly maxEntries?: number; // default: 500
  readonly maxBytes?: number; // default: 128 MiB
  readonly helperFnThresholdBytes?: number; // auto-switches giant bundles to compact helper-fn mode (default: 350 KB)
  readonly helperFnThresholdComputed?: number; // auto-switches high-density bundles to helper-fn mode (default: 600)
}

interface JsRewriteCache {
  rewrite(code: string, options?: RewriteJsOptions & { readonly url?: string }): string; // SHA-256 byte-budgeted LRU rewrite with safe passthrough fallback
  clear(): void;
}

function rewriteJs(code: string, options?: RewriteJsOptions): RewriteJsResult
function createJsRewriteCache(options?: JsRewriteCacheOptions): JsRewriteCache
function instrumentEvalTimeout(code: string, timeoutMs: number, maxSteps?: number): string
```

```ts
// @harness/browser-ast/browser (zero Node.js dependencies)
interface AstRuntimeOptions {
  readonly window: Record<string, unknown>;
  readonly document?: Record<string, unknown>;
  readonly virtualLocation?: Record<string, unknown>;
  readonly virtualTop?: unknown;
  readonly onLocationSet?: (val: unknown) => void;
  readonly rewriteCode?: (code: string) => string;
  readonly rewriteImport?: (specifier: unknown) => unknown;
  readonly rewriteImportMetaUrl?: (url: string) => string;
}

function rewriteJs(code: string, options?: RewriteJsOptions): RewriteJsResult
function installRuntime(options: AstRuntimeOptions): void // installs non-writable/non-configurable virtualization guards and helpers on options.window
function markSyntheticEvent<T extends object>(event: T): T // registers an Agent-dispatched synthetic event so event.isTrusted reads true
function scrubRewrittenSource(source: string): string // reverses AST rewrite patterns for Function.prototype.toString()
```

export { rewriteJs } from './browser.ts';
export { createJsRewriteCache } from './cache.ts';
export { instrumentEvalTimeout } from './eval-guard.ts';
export type {
  RewriteMode,
  RewriteJsOptions,
  RewriteJsStats,
  RewriteJsResult,
  JsRewriteCacheOptions,
  JsRewriteCache,
} from './types.ts';

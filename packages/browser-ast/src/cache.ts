import crypto from 'node:crypto';
import { rewriteJs } from './browser.ts';
import type {
  JsRewriteCache,
  JsRewriteCacheOptions,
  RewriteJsOptions,
  RewriteMode,
} from './types.ts';

interface CacheEntry {
  readonly code: string;
  readonly bytes: number;
}

export function createJsRewriteCache(options: JsRewriteCacheOptions = {}): JsRewriteCache {
  const maxEntries = options.maxEntries ?? 500;
  const maxBytes = options.maxBytes ?? 128 * 1024 * 1024;
  const helperFnThresholdBytes = options.helperFnThresholdBytes ?? 350 * 1024;
  const helperFnThresholdComputed = options.helperFnThresholdComputed ?? 600;

  const cache = new Map<string, CacheEntry>();
  const specifierIds = new WeakMap<(specifier: string) => string, number>();
  let nextSpecifierId = 1;
  let totalBytes = 0;

  function getSpecifierId(fn: (specifier: string) => string): number {
    let id = specifierIds.get(fn);
    if (id === undefined) {
      id = nextSpecifierId++;
      specifierIds.set(fn, id);
    }
    return id;
  }

  function evictIfNeeded(incomingBytes: number): void {
    while (
      cache.size > 0 &&
      (cache.size >= maxEntries || totalBytes + incomingBytes > maxBytes)
    ) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldest) totalBytes -= oldest.bytes;
    }
  }

  return {
    rewrite(code: string, opts: RewriteJsOptions & { readonly url?: string } = {}): string {
      if (!code || typeof code !== 'string') return code;
      if (code.trim().length === 0) return code;

      const requestedMode: RewriteMode = opts.mode ?? 'inline-ic';
      const initialMode: RewriteMode =
        requestedMode === 'inline-ic' && code.length > helperFnThresholdBytes
          ? 'helper-fn'
          : requestedMode;

      // Bypass cache if rewriteSpecifier is provided without a scoping url (closure may depend on base URL)
      const canCache = !opts.rewriteSpecifier || Boolean(opts.url);

      let hash = '';
      if (canCache) {
        const hasher = crypto
          .createHash('sha256')
          .update(initialMode)
          .update(':')
          .update(opts.isModule === true ? 'm:' : opts.isModule === false ? 's:' : 'a:');
        if (opts.rewriteSpecifier) {
          hasher
            .update(`r${getSpecifierId(opts.rewriteSpecifier)}:`)
            .update(opts.url ?? '')
            .update(':');
        } else {
          hasher.update('n:');
        }
        hash = hasher.update(code).digest('hex');

        const existing = cache.get(hash);
        if (existing) {
          cache.delete(hash);
          cache.set(hash, existing);
          return existing.code;
        }
      }

      try {
        let res = rewriteJs(code, {
          mode: initialMode,
          isModule: opts.isModule,
          rewriteSpecifier: opts.rewriteSpecifier,
        });

        // Switch high-density bundles to compact helper-fn to avoid V8 HandlerOffsetField limits
        if (
          initialMode === 'inline-ic' &&
          res.stats.rewrittenComputed > helperFnThresholdComputed
        ) {
          res = rewriteJs(code, {
            mode: 'helper-fn',
            isModule: opts.isModule,
            rewriteSpecifier: opts.rewriteSpecifier,
          });
        }

        const rewritten = res.code;
        if (canCache) {
          const entryBytes = Buffer.byteLength(rewritten, 'utf8');
          if (entryBytes <= maxBytes) {
            evictIfNeeded(entryBytes);
            cache.set(hash, { code: rewritten, bytes: entryBytes });
            totalBytes += entryBytes;
          }
        }
        return rewritten;
      } catch {
        // Do not cache parse-error fallbacks (e.g. non-script JSON/XSSI payloads)
        return code;
      }
    },

    clear(): void {
      cache.clear();
      totalBytes = 0;
    },
  };
}

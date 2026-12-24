import { parse as meriyahParse } from 'meriyah';
import { rewriteAST } from './core.ts';
import {
  installRuntime,
  markSyntheticEvent,
  scrubRewrittenSource,
} from './runtime.ts';
import type {
  AstRuntimeOptions,
  EstreeNode,
  RewriteJsOptions,
  RewriteJsResult,
  RewriteMode,
} from './types.ts';

export { installRuntime, markSyntheticEvent, scrubRewrittenSource };
export type { AstRuntimeOptions, RewriteJsOptions, RewriteJsResult, RewriteMode };

const perfNow = (): number =>
  typeof globalThis.performance !== 'undefined' && typeof globalThis.performance.now === 'function'
    ? globalThis.performance.now()
    : Date.now();

export function rewriteJs(code: string, options: RewriteJsOptions = {}): RewriteJsResult {
  const t0 = perfNow();
  const tryParse = (mod: boolean): EstreeNode =>
    meriyahParse(code, {
      module: mod,
      next: true,
      ranges: true,
      webcompat: true,
      globalReturn: false,
    }) as unknown as EstreeNode;

  let ast: EstreeNode;
  let isModule: boolean;
  if (options.isModule !== undefined) {
    isModule = options.isModule;
    ast = tryParse(isModule);
  } else {
    try {
      ast = tryParse(false);
      isModule = false;
    } catch {
      ast = tryParse(true);
      isModule = true;
    }
  }

  return rewriteAST(code, {
    ast,
    isModule,
    parseMs: perfNow() - t0,
    mode: options.mode ?? 'inline-ic',
    rewriteSpecifier: options.rewriteSpecifier,
  });
}

```ts
// @harness/bundler
interface CssIsolationOptions {
  readonly layerName?: string; // optional @layer name wrapping validated CSS rules
  readonly requireScoped?: boolean; // require [data-v-*] scoped attribute on top-level selectors
}

interface BundleEsmOptions {
  readonly entry: string;
  readonly externals?: readonly (string | RegExp)[]; // dependencies kept as external bare module specifiers
  readonly platform?: "browser" | "node";
  readonly readFile?: (path: string) => Promise<Uint8Array | undefined>; // optional remote on-demand file reader (for proxy compilation)
  readonly cssIsolation?: CssIsolationOptions; // optional CSS scoping and layer isolation for emitted CSS
}

interface BundleAsset {
  readonly code: Uint8Array;
  readonly contentType: string;
}

interface EsmBundle {
  readonly entry: string;
  readonly assets: Readonly<Record<string, BundleAsset>>; // all output JS chunks and static assets
  readonly imports: readonly string[]; // external module specifiers retained in the bundle
  readonly css?: string;
}

function bundleEsm(options: BundleEsmOptions): Promise<EsmBundle>; // bundles entry as ESM (supporting multi-chunk and static assets)
```

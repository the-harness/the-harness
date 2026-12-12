```ts
// @harness/bundler
interface BundleEsmOptions {
  readonly entry: string;
  readonly externals?: readonly string[]; // dependencies kept as external bare module specifiers
  readonly readFile?: (path: string) => Promise<Uint8Array | undefined>; // optional remote on-demand file reader (for proxy compilation)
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

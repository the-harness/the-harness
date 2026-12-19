import { OrderedList } from "@harness/di";
import { ExtensibleVariants, type VariantConstructor } from "@harness/variants";
import {
  FsCrossTargetError,
  FsError,
  FsInvalidPathError,
  FsUnsupportedError,
} from "./errors.ts";
import { FsPath } from "./path.ts";
import type {
  FsCapabilities,
  FsOperations,
  FsReadDirOptions,
  FsReadDirResult,
  FsReadOptions,
  FsReadResult,
  FsStat,
  FsWatchEvent,
  FsWatchTarget,
  FsWriteOptions,
  FsWriteResult,
} from "./types.ts";

// Extensible: backend adapters and plugins register providers for concrete FsPath variants.
export interface FsProvider<P extends FsPath = FsPath> extends FsOperations<P> {
  readonly type: VariantConstructor<P>;
  match?(path: P): boolean;
  capabilities(path: P, signal?: AbortSignal): Promise<FsCapabilities> | FsCapabilities;
}

export interface FsServiceOptions {
  /** Allow forwarding fallback (unknown subclass) FsPath variants; enable only on Surface X. */
  readonly allowFallbackForwarding?: boolean;
}

// Compute specificity directly from provider.type's own inheritance chain so HMR separation
// between pre-reload path instances and reloaded classes never affects tie-breaking.
function providerSpecificity(ctor: VariantConstructor<FsPath>): number {
  let depth = 0;
  let current: unknown = ctor;
  while (
    typeof current === "function" &&
    current !== ExtensibleVariants &&
    current !== Function.prototype
  ) {
    depth += 1;
    current = Object.getPrototypeOf(current);
  }
  return depth;
}

async function* mergeAsyncIterables<T>(
  factories: ReadonlyArray<(signal: AbortSignal) => AsyncIterable<T>>,
  signal?: AbortSignal,
): AsyncIterable<T> {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  const internal = new AbortController();
  const onAbort = () => internal.abort(signal?.reason);
  signal?.addEventListener("abort", onAbort, { once: true });

  const queue: T[] = [];
  let failure: unknown = undefined;
  let hasFailure = false;
  let remaining = factories.length;
  let wake: (() => void) | undefined;

  const notify = () => {
    const fn = wake;
    wake = undefined;
    fn?.();
  };

  const pumps = factories.map(async (factory) => {
    try {
      for await (const item of factory(internal.signal)) {
        if (internal.signal.aborted) break;
        queue.push(item);
        notify();
      }
    } catch (error) {
      if (!internal.signal.aborted && !hasFailure) {
        hasFailure = true;
        failure = error;
        internal.abort(error);
        notify();
      }
    } finally {
      remaining -= 1;
      notify();
    }
  });

  try {
    while (true) {
      if (queue.length > 0) {
        yield queue.shift()!;
        continue;
      }
      if (hasFailure) {
        throw failure;
      }
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      if (remaining === 0) {
        return;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    internal.abort();
    await Promise.allSettled(pumps);
  }
}

export class FsService implements Required<FsOperations<FsPath>> {
  private readonly providers = new OrderedList<FsProvider<FsPath>>();
  private readonly allowFallbackForwarding: boolean;

  constructor(options: FsServiceOptions = {}) {
    this.allowFallbackForwarding = options.allowFallbackForwarding ?? false;
  }

  useProvider<P extends FsPath>(provider: FsProvider<P>): void {
    this.providers.add(provider as unknown as FsProvider<FsPath>);
  }

  private resolveProvider(path: FsPath): FsProvider<FsPath> {
    if (!(path instanceof FsPath)) {
      throw new FsError(FsInvalidPathError.create(), "Expected an FsPath instance");
    }
    if (!this.allowFallbackForwarding && ExtensibleVariants.isFallback(path)) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `Unsupported fallback path variant: ${ExtensibleVariants.getVariantChain(path).join(" -> ")}`,
      );
    }

    let maxDepth = -1;
    let matched: FsProvider<FsPath>[] = [];
    for (const provider of this.providers.values) {
      if (!(path instanceof provider.type)) continue;
      if (provider.match && !provider.match(path)) continue;
      const depth = providerSpecificity(provider.type);
      if (depth > maxDepth) {
        maxDepth = depth;
        matched = [provider];
      } else if (depth === maxDepth) {
        matched.push(provider);
      }
    }

    if (matched.length === 0) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `No filesystem provider registered for path: ${path.display ?? path.key}`,
      );
    }
    if (matched.length > 1) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `Ambiguous filesystem providers (${matched.length}) claimed path at specificity ${maxDepth}: ${path.display ?? path.key}`,
      );
    }
    return matched[0]!;
  }

  async capabilities(path: FsPath, signal?: AbortSignal): Promise<FsCapabilities> {
    const provider = this.resolveProvider(path);
    return await provider.capabilities(path, signal);
  }

  async stat(path: FsPath, signal?: AbortSignal): Promise<FsStat> {
    const provider = this.resolveProvider(path);
    return await provider.stat(path, signal);
  }

  async read(path: FsPath, options?: FsReadOptions, signal?: AbortSignal): Promise<FsReadResult> {
    const provider = this.resolveProvider(path);
    return await provider.read(path, options, signal);
  }

  async write(
    path: FsPath,
    bytes: Uint8Array,
    options?: FsWriteOptions,
    signal?: AbortSignal,
  ): Promise<FsWriteResult> {
    const provider = this.resolveProvider(path);
    if (!provider.write) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `write is not supported for path: ${path.display ?? path.key}`,
      );
    }
    return await provider.write(path, bytes, options, signal);
  }

  async readStream(path: FsPath, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const provider = this.resolveProvider(path);
    if (!provider.readStream) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `readStream is not supported for path: ${path.display ?? path.key}`,
      );
    }
    return await provider.readStream(path, signal);
  }

  async writeStream(
    path: FsPath,
    stream: ReadableStream<Uint8Array>,
    signal?: AbortSignal,
  ): Promise<FsWriteResult> {
    const provider = this.resolveProvider(path);
    if (!provider.writeStream) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `writeStream is not supported for path: ${path.display ?? path.key}`,
      );
    }
    return await provider.writeStream(path, stream, signal);
  }

  async readDir(
    path: FsPath,
    options?: FsReadDirOptions,
    signal?: AbortSignal,
  ): Promise<FsReadDirResult> {
    const provider = this.resolveProvider(path);
    if (!provider.readDir) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `readDir is not supported for path: ${path.display ?? path.key}`,
      );
    }
    return await provider.readDir(path, options, signal);
  }

  async mkdir(path: FsPath, signal?: AbortSignal): Promise<void> {
    const provider = this.resolveProvider(path);
    if (!provider.mkdir) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `mkdir is not supported for path: ${path.display ?? path.key}`,
      );
    }
    await provider.mkdir(path, signal);
  }

  async rename(
    from: FsPath,
    to: FsPath,
    options?: { readonly expectedVersion?: string },
    signal?: AbortSignal,
  ): Promise<{ readonly path: FsPath; readonly version?: string }> {
    const fromProvider = this.resolveProvider(from);
    const toProvider = this.resolveProvider(to);
    if (fromProvider !== toProvider) {
      throw new FsError(
        FsCrossTargetError.create({ from, to }),
        `Cannot rename across different filesystem providers: ${from.display ?? from.key} -> ${to.display ?? to.key}`,
      );
    }
    if (!fromProvider.rename) {
      throw new FsError(
        FsUnsupportedError.create({ path: from }),
        `rename is not supported for path: ${from.display ?? from.key}`,
      );
    }
    return await fromProvider.rename(from, to, options, signal);
  }

  async delete(
    path: FsPath,
    options?: { readonly recursive?: boolean },
    signal?: AbortSignal,
  ): Promise<boolean> {
    const provider = this.resolveProvider(path);
    if (!provider.delete) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `delete is not supported for path: ${path.display ?? path.key}`,
      );
    }
    return await provider.delete(path, options, signal);
  }

  watch(targets: readonly FsWatchTarget[], signal?: AbortSignal): AsyncIterable<FsWatchEvent> {
    if (targets.length === 0) {
      return (async function* () {})();
    }

    const grouped = new Map<FsProvider<FsPath>, FsWatchTarget[]>();
    for (const target of targets) {
      const provider = this.resolveProvider(target.path);
      if (!provider.watch) {
        throw new FsError(
          FsUnsupportedError.create({ path: target.path }),
          `watch is not supported for path: ${target.path.display ?? target.path.key}`,
        );
      }
      let bucket = grouped.get(provider);
      if (!bucket) {
        bucket = [];
        grouped.set(provider, bucket);
      }
      bucket.push(target);
    }

    if (grouped.size === 1) {
      const [[provider, groupTargets]] = grouped.entries();
      return provider.watch!(groupTargets, signal);
    }

    const factories = [...grouped.entries()].map(
      ([provider, groupTargets]) => (childSignal: AbortSignal) =>
        provider.watch!(groupTargets, childSignal),
    );
    return mergeAsyncIterables(factories, signal);
  }
}

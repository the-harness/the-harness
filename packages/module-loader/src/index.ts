import { createHash } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createRequire, registerHooks, type ModuleHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { bundleEsm, type EsmBundle } from "@harness/bundler";
import { onServiceInit, optionalInject } from "@harness/di";
import { OsFsPath, type FsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { onScopeDispose } from "reactivity";

const HOST_EXTERNALS: readonly (string | RegExp)[] = [/^@harness\//, "reactivity", "zod"];

const CACHE_DIR = join(tmpdir(), "harness-module-loader-cache");

export interface ModuleLoaderOptions {
  // Set only when the host itself runs from source under a module runner (Vite SSR) that can import TS directly.
  // Modules inside it are imported as-is so they share the host's module graph and HMR instead of being bundled.
  readonly sourceRoot?: string;
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isSourceModule(sourceRoot: string, path: string): boolean {
  return isInside(join(sourceRoot, "packages"), path) || isInside(join(sourceRoot, "apps"), path);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function safeJoin(root: string, relPath: string): string {
  const target = join(root, relPath);
  if (!isInside(root, target)) {
    throw new Error(`Invalid bundle asset path outside cache root: ${relPath}`);
  }
  return target;
}

function hashBundle(entryPath: string, bundle: EsmBundle): string {
  const hash = createHash("sha256");
  hash.update(entryPath);
  hash.update("\0");
  hash.update(bundle.entry);
  for (const name of Object.keys(bundle.assets).sort()) {
    hash.update("\0");
    hash.update(name);
    hash.update("\0");
    hash.update(bundle.assets[name]!.code);
  }
  return hash.digest("hex").slice(0, 24);
}

function resolveHostExternal(specifier: string, preferEsm = false): string | undefined {
  if (preferEsm && !specifier.startsWith("@harness/")) {
    try {
      const url = import.meta.resolve(specifier);
      if (url.startsWith("file://")) return fileURLToPath(url);
    } catch {
      // Fallback to createRequire below.
    }
  }
  const bases = [process.argv[1], import.meta.url].filter((base) => base !== undefined);
  for (const base of bases) {
    try {
      return createRequire(base).resolve(specifier);
    } catch {
      // Try next resolution base.
    }
  }
  return undefined;
}

// Bundles live in CACHE_DIR, so Node cannot resolve their externals from there; resolve them as the host would.
function registerExternalsResolveHook(): ModuleHooks {
  const cacheUrlPrefix = pathToFileURL(CACHE_DIR).href;
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        context.parentURL?.startsWith(cacheUrlPrefix) &&
        !specifier.startsWith(".") &&
        !specifier.startsWith("/") &&
        !specifier.startsWith("node:")
      ) {
        const resolved = resolveHostExternal(specifier);
        if (resolved !== undefined) {
          return { url: pathToFileURL(resolved).href, shortCircuit: true };
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

export class ModuleLoaderService {
  private readonly identity = optionalInject(HarnessIdentityService);
  private hooks: ModuleHooks | undefined;

  constructor(private readonly options: ModuleLoaderOptions = {}) {
    onScopeDispose(() => this.hooks?.deregister());
    onServiceInit(() => {
      this.hooks = registerExternalsResolveHook();
    });
  }

  private isLocalOsPath(path: FsPath): path is OsFsPath {
    return (
      path instanceof OsFsPath &&
      path.executorId === undefined &&
      (this.identity === undefined || path.harnessId === this.identity.id)
    );
  }

  async load<T = unknown>(entry: FsPath): Promise<T> {
    if (!this.isLocalOsPath(entry)) {
      throw new Error(`Cannot load non-local module '${entry.display}'.`);
    }

    let fileStat;
    try {
      fileStat = await stat(entry.path);
    } catch (error) {
      throw new Error(`Failed to resolve module '${entry.display}': ${formatError(error)}`, {
        cause: error,
      });
    }
    if (!fileStat.isFile()) {
      throw new Error(`Failed to resolve module '${entry.display}': Target path is not a file.`);
    }

    const { sourceRoot } = this.options;
    const specifier =
      sourceRoot !== undefined && isSourceModule(sourceRoot, entry.path)
        ? pathToFileURL(entry.path).href
        : await this.bundle(entry);
    try {
      return (await import(/* @vite-ignore */ specifier)) as T;
    } catch (error) {
      throw new Error(`Failed to load module '${entry.display}': ${formatError(error)}`, {
        cause: error,
      });
    }
  }

  private async bundle(entry: OsFsPath): Promise<string> {
    let bundle: EsmBundle;
    try {
      bundle = await bundleEsm({
        entry: entry.path,
        platform: "node",
        externals: HOST_EXTERNALS,
      });
    } catch (error) {
      throw new Error(`Failed to compile module '${entry.display}': ${formatError(error)}`, {
        cause: error,
      });
    }

    const rewriteForRunner = this.options.sourceRoot !== undefined;
    const instrumentVariants = bundle.imports.some(
      (spec) => spec === "@harness/variants" || spec.startsWith("@harness/variants/"),
    );
    const outDir = join(
      CACHE_DIR,
      hashBundle(
        entry.path + (rewriteForRunner ? "\0ssr" : "") + (instrumentVariants ? "\0v3" : ""),
        bundle,
      ),
    );
    const outEntry = safeJoin(outDir, bundle.entry);
    try {
      await stat(outEntry);
      return pathToFileURL(outEntry).href;
    } catch {
      // Cache miss; write bundle assets below.
    }
    await mkdir(outDir, { recursive: true });
    for (const [name, asset] of Object.entries(bundle.assets)) {
      const target = safeJoin(outDir, name);
      await mkdir(dirname(target), { recursive: true });
      let code: Uint8Array | string = asset.code;
      const isScript = name.endsWith(".mjs") || name.endsWith(".js");
      if (isScript && (rewriteForRunner || (instrumentVariants && name === bundle.entry))) {
        let text = Buffer.from(asset.code).toString("utf8");
        if (rewriteForRunner) {
          for (const spec of bundle.imports) {
            const resolved = resolveHostExternal(spec, true);
            if (resolved !== undefined) {
              text = text
                .replaceAll(`"${spec}"`, JSON.stringify(resolved))
                .replaceAll(`'${spec}'`, JSON.stringify(resolved));
            }
          }
        }
        // Wrap entry evaluation with @harness/hot so re-loading a modified bundle replaces its own @variant registrations.
        if (instrumentVariants && name === bundle.entry) {
          const hotSpec = JSON.stringify(
            resolveHostExternal("@harness/hot", true) ?? "@harness/hot",
          );
          const moduleId = JSON.stringify(entry.path);
          text =
            `import { beginModuleEvaluation as __harnessBeginModuleEvaluation, endModuleEvaluation as __harnessEndModuleEvaluation } from ${hotSpec};\n` +
            `__harnessBeginModuleEvaluation(${moduleId});\n` +
            text +
            `\n__harnessEndModuleEvaluation(${moduleId});\n`;
        }
        code = text;
      }
      await writeFile(target, code);
    }
    return pathToFileURL(outEntry).href;
  }
}

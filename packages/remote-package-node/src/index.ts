import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Scope } from "@harness/di";
import {
  isRemotePackageManifestValid,
  RemotePackageClient,
  type RemotePackageDescriptor,
  type RemotePackageLoader,
  type RemotePackageManifest,
  type VerifiedRemotePackageBundle,
} from "@harness/remote-package/client";
import { getCurrentScope, onScopeDispose } from "reactivity";

export interface NodeRemotePackageHostModule {
  readonly version?: string;
  readonly exports: Record<string, unknown>;
}

export interface NodeRemotePackageClientOptions {
  readonly hostModules?: Readonly<Record<string, NodeRemotePackageHostModule>>;
  readonly cacheDir?: string;
  readonly harnessId?: string;
  readonly hostScope?: Scope;
}

interface RegisteredHostClient {
  readonly urlPrefix: string;
  readonly modules: ReadonlyMap<string, Record<string, unknown>>;
}

const HOST_REGISTRY_SYMBOL = Symbol.for("harness.remotePackage.nodeHostRegistry");
const HOST_URL_SCHEME = "harness-node-host:";

function getHostRegistry(): Map<string, RegisteredHostClient> {
  const g = globalThis as Record<symbol, Map<string, RegisteredHostClient> | undefined>;
  if (!g[HOST_REGISTRY_SYMBOL]) {
    g[HOST_REGISTRY_SYMBOL] = new Map();
  }
  return g[HOST_REGISTRY_SYMBOL];
}

let hooksRegistered = false;

function ensureNodeModuleHooks(): void {
  if (hooksRegistered) return;
  hooksRegistered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL) {
        const registry = getHostRegistry();
        for (const [clientId, client] of registry) {
          if (context.parentURL.startsWith(client.urlPrefix) && client.modules.has(specifier)) {
            return {
              url: `${HOST_URL_SCHEME}${encodeURIComponent(clientId)}/${encodeURIComponent(specifier)}`,
              shortCircuit: true,
            };
          }
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (!url.startsWith(HOST_URL_SCHEME)) {
        return nextLoad(url, context);
      }
      const rest = url.slice(HOST_URL_SCHEME.length);
      const slash = rest.indexOf("/");
      const clientId = decodeURIComponent(rest.slice(0, slash));
      const specifier = decodeURIComponent(rest.slice(slash + 1));
      const exportsObj = getHostRegistry().get(clientId)?.modules.get(specifier);
      if (!exportsObj) {
        throw new Error(`Host module '${specifier}' is no longer registered.`);
      }
      const lines = Object.keys(exportsObj)
        .filter((key) => key !== "default" && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key))
        .map((key, i) => `const __e${i} = mod[${JSON.stringify(key)}]; export { __e${i} as ${key} };`);
      if ("default" in exportsObj) {
        lines.push(`export default mod["default"];`);
      }
      const source = [
        `const mod = globalThis[Symbol.for("harness.remotePackage.nodeHostRegistry")].get(${JSON.stringify(clientId)}).modules.get(${JSON.stringify(specifier)});`,
        ...lines,
      ].join("\n");
      return { format: "module", source, shortCircuit: true };
    },
  });
}

function safeJoin(root: string, relPath: string): string {
  const target = join(root, relPath);
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Invalid asset path outside package root: ${relPath}`);
  }
  return target;
}

function toHostApi(
  hostModules: Readonly<Record<string, NodeRemotePackageHostModule>> | undefined,
): Readonly<Record<string, string>> | undefined {
  if (!hostModules) return undefined;
  const api: Record<string, string> = {};
  for (const [specifier, mod] of Object.entries(hostModules)) {
    api[specifier] = mod.version ?? "*";
  }
  return api;
}

async function importNodeModule<T>(url: string): Promise<T> {
  if (process.env.VITEST) {
    try {
      const req = createRequire(import.meta.url);
      const { nativeImport } = req("./native-import.cjs") as {
        nativeImport: <M>(target: string) => Promise<M>;
      };
      return await nativeImport<T>(url);
    } catch {
      // Bundled workers running under inherited VITEST env fall back to native import().
    }
  }
  return (await import(/* @vite-ignore */ url)) as T;
}

function createNodePackageLoader(cacheDir: string): RemotePackageLoader {
  function dirFor(descriptor: RemotePackageDescriptor): string {
    return join(cacheDir, encodeURIComponent(descriptor.id), encodeURIComponent(descriptor.revision));
  }

  return {
    async loadCached<T = unknown>(
      descriptor: RemotePackageDescriptor,
      hostApiKey: string,
      hostApi: Readonly<Record<string, string>> | undefined,
    ): Promise<T | undefined> {
      const pkgDir = dirFor(descriptor);
      try {
        const raw = await readFile(join(pkgDir, "__manifest__.json"), "utf8");
        const manifest = JSON.parse(raw) as Partial<RemotePackageManifest>;
        if (isRemotePackageManifestValid(manifest, descriptor, hostApiKey, hostApi)) {
          return await importNodeModule<T>(pathToFileURL(safeJoin(pkgDir, manifest.entry)).href);
        }
      } catch {}
      return undefined;
    },

    async loadBundle<T = unknown>(
      descriptor: RemotePackageDescriptor,
      bundle: VerifiedRemotePackageBundle,
      hostApiKey: string,
    ): Promise<T> {
      const pkgRoot = join(cacheDir, encodeURIComponent(descriptor.id));
      const pkgDir = dirFor(descriptor);
      await rm(pkgRoot, { recursive: true, force: true });
      await mkdir(pkgDir, { recursive: true });

      for (const [name, asset] of Object.entries(bundle.assets)) {
        const filePath = safeJoin(pkgDir, name);
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, asset.bytes);
      }

      const manifest: RemotePackageManifest = {
        entry: bundle.entry,
        revision: bundle.revision,
        hostApiKey,
        imports: bundle.imports,
      };
      await writeFile(join(pkgDir, "__manifest__.json"), JSON.stringify(manifest), "utf8");

      return await importNodeModule<T>(pathToFileURL(safeJoin(pkgDir, bundle.entry)).href);
    },
  };
}

export class NodeRemotePackageClient extends RemotePackageClient {
  constructor(options: NodeRemotePackageClientOptions = {}) {
    const rawCacheDir = options.cacheDir ?? join(tmpdir(), "harness-remote-pkg-cache", randomUUID());
    mkdirSync(rawCacheDir, { recursive: true });
    const cacheDir = realpathSync(rawCacheDir);
    const clientId = randomUUID();
    const modules = new Map<string, Record<string, unknown>>();
    for (const [specifier, mod] of Object.entries(options.hostModules ?? {})) {
      modules.set(specifier, mod.exports);
    }

    super({
      hostApi: toHostApi(options.hostModules),
      platform: "node",
      harnessId: options.harnessId,
      hostScope: options.hostScope,
      loader: createNodePackageLoader(cacheDir),
    });

    if (modules.size > 0) {
      ensureNodeModuleHooks();
      getHostRegistry().set(clientId, {
        urlPrefix: pathToFileURL(cacheDir).href,
        modules,
      });
      if (getCurrentScope()) {
        onScopeDispose(() => {
          getHostRegistry().delete(clientId);
        });
      }
    }
  }
}

export * from "@harness/remote-package/types";

import { createHash } from "node:crypto";
import { readFile as fsReadFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { bundleEsm, type CssIsolationOptions, type EsmBundle } from "@harness/bundler";
import {
  dispatchServerCall,
  isServerTransport,
  type ServerTransport,
  type TransportClient,
} from "@harness/transport";
import {
  RemotePackageRpc,
  type FetchBundleResult,
  type RemotePackageBundle,
  type RemotePackageBundleAsset,
  type RemotePackagePlatform,
} from "./types.ts";

export interface RemotePackageEntry {
  readonly id: string;
  readonly entry: string;
  readonly revision: string;
  readonly root?: string;
}

interface RegisteredPackage {
  readonly entry: string;
  readonly root: string;
  readonly revision: string;
  readonly bundles: Map<string, Promise<FetchBundleResult>>;
}

export type HarnessTransportResolver = (harnessId: string) => Promise<TransportClient | ServerTransport>;

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function isInsideAncestorNodeModules(root: string, child: string): boolean {
  let dir = root;
  while (true) {
    if (isInside(join(dir, "node_modules"), child)) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

const PACKAGE_CSS_ISOLATION: CssIsolationOptions = {
  layerName: "plugin",
  requireScoped: true,
};

function encodeBundle(revision: string, esm: EsmBundle): RemotePackageBundle {
  const assets: Record<string, RemotePackageBundleAsset> = {};
  for (const [name, asset] of Object.entries(esm.assets)) {
    const bytes = Buffer.from(asset.code);
    assets[name] = {
      code: bytes.toString("base64"),
      contentType: asset.contentType,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }
  return {
    revision,
    entry: esm.entry,
    assets,
    imports: esm.imports,
    ...(esm.css ? { css: esm.css } : {}),
  };
}

async function callRemoteRpc<T>(
  target: TransportClient | ServerTransport,
  endpoint: string,
  input: unknown,
): Promise<T> {
  const route = `rpc:${RemotePackageRpc.namespace}.${endpoint}`;
  const payload = { scope: [], body: JSON.stringify(input) };
  const raw = !isServerTransport(target)
    ? await target.call(route, payload)
    : await dispatchServerCall(target, route, payload);
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as T;
}

export const REMOTE_PACKAGE_HANDLERS = Symbol("harness.remotePackage.handlers");

export interface RemotePackageHandlers {
  fetchBundle(
    id: string,
    externals: readonly string[],
    platform?: RemotePackagePlatform,
  ): Promise<FetchBundleResult>;
  readFile(id: string, filePath: string): Promise<string | null>;
  bundleRemote(
    harnessId: string,
    id: string,
    externals: readonly string[],
    platform?: RemotePackagePlatform,
  ): Promise<RemotePackageBundle>;
}

export class RemotePackageService {
  private readonly packages = new Map<string, RegisteredPackage>();
  private readonly remoteBundles = new Map<string, Promise<RemotePackageBundle>>();
  private resolveHarness?: HarnessTransportResolver;

  useHarnessResolver(resolve: HarnessTransportResolver): void {
    this.resolveHarness = resolve;
  }

  register({ id, entry, revision, root }: RemotePackageEntry): () => void {
    const registered: RegisteredPackage = {
      entry,
      root: root ?? dirname(entry),
      revision,
      bundles: new Map(),
    };
    this.packages.set(id, registered);
    return () => {
      if (this.packages.get(id) === registered) {
        this.packages.delete(id);
      }
    };
  }

  [REMOTE_PACKAGE_HANDLERS](): RemotePackageHandlers {
    return {
      fetchBundle: (id, externals, platform) => this.fetchBundle(id, externals, platform),
      readFile: (id, filePath) => this.readFile(id, filePath),
      bundleRemote: (harnessId, id, externals, platform) =>
        this.bundleRemote(harnessId, id, externals, platform),
    };
  }

  private fetchBundle(
    id: string,
    externals: readonly string[],
    platform: RemotePackagePlatform = "browser",
  ): Promise<FetchBundleResult> {
    const registered = this.packages.get(id);
    if (!registered) {
      throw new Error(`Unknown remote package: ${id}`);
    }
    const sorted = [...new Set(externals)].sort();
    const key = JSON.stringify({ platform, externals: sorted });
    const cached = registered.bundles.get(key);
    if (cached) return cached;
    const pending = bundleEsm({
      entry: registered.entry,
      externals: sorted,
      platform,
      ...(platform === "browser" ? { cssIsolation: PACKAGE_CSS_ISOLATION } : {}),
    })
      .then((esm): FetchBundleResult => ({ kind: "bundle", bundle: encodeBundle(registered.revision, esm) }))
      .catch((error): FetchBundleResult => {
        if (
          error instanceof Error &&
          (error.message.includes("vite-plus is unavailable in stdio mode") ||
            error.message.includes("Pre-built entry cannot use") ||
            error.message.includes("Only pre-built"))
        ) {
          return { kind: "source", entry: registered.entry, revision: registered.revision };
        }
        throw error;
      });
    const guarded = pending.catch((error) => {
      if (registered.bundles.get(key) === guarded) registered.bundles.delete(key);
      throw error;
    });
    registered.bundles.set(key, guarded);
    return guarded;
  }

  private async readFile(id: string, filePath: string): Promise<string | null> {
    const registered = this.packages.get(id);
    if (!registered) {
      throw new Error(`Unknown remote package: ${id}`);
    }
    let real: string;
    let realRoot: string;
    try {
      [real, realRoot] = await Promise.all([realpath(filePath), realpath(registered.root)]);
    } catch {
      return null;
    }
    if (!isInside(realRoot, real) && !isInsideAncestorNodeModules(realRoot, real)) {
      throw new Error("Access denied outside package root and node_modules.");
    }
    try {
      const data = await fsReadFile(real);
      return data.toString("base64");
    } catch {
      return null;
    }
  }

  private async bundleRemote(
    harnessId: string,
    id: string,
    externals: readonly string[],
    platform: RemotePackagePlatform = "browser",
  ): Promise<RemotePackageBundle> {
    if (!this.resolveHarness) {
      throw new Error("Remote source bundling is unavailable without a harness resolver.");
    }
    const sorted = [...new Set(externals)].sort();
    const transport = await this.resolveHarness(harnessId);
    const initial = await callRemoteRpc<FetchBundleResult>(transport, "fetchBundle", {
      id,
      externals: sorted,
      platform,
    });
    if (initial.kind === "bundle") return initial.bundle;

    const cacheKey = `${harnessId}:${id}:${initial.revision}:${platform}:${JSON.stringify(sorted)}`;
    const cached = this.remoteBundles.get(cacheKey);
    if (cached) return cached;

    const pending = bundleEsm({
      entry: initial.entry,
      externals: sorted,
      platform,
      ...(platform === "browser" ? { cssIsolation: PACKAGE_CSS_ISOLATION } : {}),
      readFile: async (path) => {
        const b64 = await callRemoteRpc<string | null>(transport, "readFile", { id, path });
        return b64 === null ? undefined : Buffer.from(b64, "base64");
      },
    }).then((esm) => encodeBundle(initial.revision, esm));

    const guarded = pending.catch((error) => {
      if (this.remoteBundles.get(cacheKey) === guarded) this.remoteBundles.delete(cacheKey);
      throw error;
    });
    this.remoteBundles.set(cacheKey, guarded);
    return await guarded;
  }
}

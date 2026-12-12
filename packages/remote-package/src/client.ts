import { inject, type Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { satisfies } from "semver";
import {
  RemotePackageRpc,
  type RemotePackageBundle,
  type RemotePackageDescriptor,
  type RemotePackagePlatform,
} from "./types.ts";

export interface RemotePackageManifest {
  readonly entry: string;
  readonly revision: string;
  readonly hostApiKey: string;
  readonly imports: readonly string[];
}

export function isRemotePackageManifestValid(
  manifest: Partial<RemotePackageManifest>,
  descriptor: RemotePackageDescriptor,
  hostApiKey: string,
  hostApi: Readonly<Record<string, string>> | undefined,
): manifest is RemotePackageManifest {
  return (
    typeof manifest.entry === "string" &&
    manifest.revision === descriptor.revision &&
    manifest.hostApiKey === hostApiKey &&
    Array.isArray(manifest.imports) &&
    (!hostApi || manifest.imports.every((ext) => Object.hasOwn(hostApi, ext)))
  );
}

export interface VerifiedRemotePackageAsset {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly contentType: string;
  readonly sha256: string;
}

export interface VerifiedRemotePackageBundle {
  readonly revision: string;
  readonly entry: string;
  readonly assets: Readonly<Record<string, VerifiedRemotePackageAsset>>;
  readonly imports: readonly string[];
  readonly css?: string;
}

// Extensible interface: implemented by each runtime (Browser / Node) for verified asset caching and module loading.
export interface RemotePackageLoader {
  loadCached?<T = unknown>(
    descriptor: RemotePackageDescriptor,
    hostApiKey: string,
    hostApi: Readonly<Record<string, string>> | undefined,
  ): Promise<T | undefined>;
  loadBundle<T = unknown>(
    descriptor: RemotePackageDescriptor,
    bundle: VerifiedRemotePackageBundle,
    hostApiKey: string,
  ): Promise<T>;
}

export interface RemotePackageClientOptions {
  readonly hostApi?: Readonly<Record<string, string>>;
  readonly platform?: RemotePackagePlatform;
  readonly harnessId?: string;
  readonly hostScope?: Scope;
  readonly loader: RemotePackageLoader;
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function resolveHostVersion(pkg: string, hostApi: Readonly<Record<string, string>>): string | undefined {
  if (Object.hasOwn(hostApi, pkg)) return hostApi[pkg];
  const prefix = `${pkg}/`;
  for (const [specifier, version] of Object.entries(hostApi)) {
    if (specifier.startsWith(prefix)) return version;
  }
  return undefined;
}

function checkCompatibility(
  descriptor: RemotePackageDescriptor,
  hostApi: Readonly<Record<string, string>>,
): void {
  for (const [pkg, range] of Object.entries(descriptor.dependencies ?? {})) {
    const version = resolveHostVersion(pkg, hostApi);
    if (!version) continue;
    if (!satisfies(version, range)) {
      throw new Error(`Incompatible host dependency ${pkg}: requires ${range}, host provides ${version}.`);
    }
  }
}

function verifyImports(
  bundle: RemotePackageBundle,
  hostApi: Readonly<Record<string, string>> | undefined,
  platform: RemotePackagePlatform | undefined,
): void {
  if (!hostApi) return;
  for (const ext of bundle.imports) {
    if (platform === "node" && ext.startsWith("node:")) continue;
    if (!Object.hasOwn(hostApi, ext)) {
      throw new Error(`Missing host module: ${ext}.`);
    }
  }
}

export class RemotePackageClient {
  private readonly client = inject(RpcClientService).use(RemotePackageRpc);
  private readonly harnessId: string;
  private readonly hostApiKey: string;
  private readonly options: RemotePackageClientOptions;

  constructor(options: RemotePackageClientOptions) {
    this.options = options;
    this.harnessId = options.harnessId ?? "local";
    this.hostApiKey = JSON.stringify(
      Object.entries(options.hostApi ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    );
  }

  async load<T = unknown>(descriptor: RemotePackageDescriptor): Promise<T> {
    const { hostApi, hostScope, loader } = this.options;
    if (hostApi) checkCompatibility(descriptor, hostApi);

    const cached = await loader.loadCached?.<T>(descriptor, this.hostApiKey, hostApi);
    if (cached !== undefined) {
      return cached;
    }

    const externals = hostApi ? Object.keys(hostApi) : [];
    const fetched = await this.client.fetchBundle({
      id: descriptor.id,
      externals,
      platform: this.options.platform,
    });
    let bundle: RemotePackageBundle;
    if (fetched.kind === "bundle") {
      bundle = fetched.bundle;
    } else {
      if (!hostScope) {
        throw new Error("Host bundler unavailable for remote source package.");
      }
      const hostRpc = hostScope.run(() => hostScope.get(RpcClientService).use(RemotePackageRpc));
      bundle = await hostRpc.bundleRemote({
        harnessId: this.harnessId,
        id: descriptor.id,
        externals,
        platform: this.options.platform,
      });
    }

    if (bundle.revision !== descriptor.revision) {
      throw new Error(`Remote package revision mismatch for ${descriptor.id}.`);
    }
    verifyImports(bundle, hostApi, this.options.platform);

    const assets: Record<string, VerifiedRemotePackageAsset> = {};
    for (const [name, asset] of Object.entries(bundle.assets)) {
      const bytes = base64ToBytes(asset.code);
      if ((await sha256Hex(bytes)) !== asset.sha256) {
        throw new Error(`Remote package integrity check failed for ${descriptor.id} (${name}).`);
      }
      assets[name] = {
        bytes,
        contentType: asset.contentType,
        sha256: asset.sha256,
      };
    }

    return loader.loadBundle<T>(
      descriptor,
      {
        revision: bundle.revision,
        entry: bundle.entry,
        assets,
        imports: bundle.imports,
        ...(bundle.css ? { css: bundle.css } : {}),
      },
      this.hostApiKey,
    );
  }
}

export * from "./types.ts";

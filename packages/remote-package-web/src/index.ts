import type { Scope } from "@harness/di";
import {
  isRemotePackageManifestValid,
  RemotePackageClient,
  type RemotePackageDescriptor,
  type RemotePackageLoader,
  type RemotePackageManifest,
  type VerifiedRemotePackageBundle,
} from "@harness/remote-package/client";
import { getCurrentScope, onScopeDispose, type EffectScope } from "vue";

export interface WebRemotePackageClientOptions {
  readonly hostApi?: Readonly<Record<string, string>>;
  readonly harnessId?: string;
  readonly hostScope?: Scope;
}

const SW_PATH = "/__remote_pkg_sw__.js";
const SW_PREFIX = "/__remote_pkg__/";
const CACHE_NAME = "harness:remote-package:v1";

let swReady: Promise<void> | undefined;

function ensureServiceWorker(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return Promise.reject(new Error("Service Worker is unavailable in this environment."));
  }
  return (swReady ??= (async () => {
    await navigator.serviceWorker.register(SW_PATH, { scope: "/" });
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
      });
    }
  })().catch((error) => {
    swReady = undefined;
    throw error;
  }));
}

async function mountStylesheet(href: string, id: string): Promise<HTMLLinkElement> {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.dataset.remotePackage = id;
  await new Promise<void>((resolve) => {
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener("error", () => resolve(), { once: true });
    document.head.appendChild(link);
  });
  return link;
}

async function evictStaleRevisions(cache: Cache, pkgPrefix: string, activePrefix: string): Promise<void> {
  for (const req of await cache.keys()) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith(pkgPrefix) && !pathname.startsWith(activePrefix)) {
      await cache.delete(req);
    }
  }
}

interface CachedManifest extends RemotePackageManifest {
  readonly css?: string;
}

function createWebPackageLoader(
  harnessId: string,
  callerScopes: WeakMap<RemotePackageDescriptor, EffectScope>,
): RemotePackageLoader {
  function prefixFor(descriptor: RemotePackageDescriptor): { pkgPrefix: string; prefix: string } {
    const pkgPrefix = `${SW_PREFIX}${encodeURIComponent(harnessId)}/${encodeURIComponent(descriptor.id)}/`;
    const prefix = `${pkgPrefix}${encodeURIComponent(descriptor.revision)}/`;
    return { pkgPrefix, prefix };
  }

  async function importWithStyle<T>(
    descriptor: RemotePackageDescriptor,
    prefix: string,
    entry: string,
    css: string | undefined,
    cache: Cache,
  ): Promise<T> {
    const styleUrl = `${prefix}__style__.css`;
    let style: HTMLLinkElement | undefined;
    if (css && typeof document !== "undefined") {
      if (!(await cache.match(styleUrl))) {
        await cache.put(
          styleUrl,
          new Response(css, { headers: { "content-type": "text/css; charset=utf-8" } }),
        );
      }
      style = await mountStylesheet(styleUrl, descriptor.id);
      const callerScope = callerScopes.get(descriptor);
      if (callerScope?.active) {
        callerScope.run(() => onScopeDispose(() => style?.remove()));
      }
    }

    try {
      return (await import(/* @vite-ignore */ `${prefix}${entry}`)) as T;
    } catch (error) {
      style?.remove();
      throw error;
    }
  }

  return {
    async loadCached<T = unknown>(
      descriptor: RemotePackageDescriptor,
      hostApiKey: string,
      hostApi: Readonly<Record<string, string>> | undefined,
    ): Promise<T | undefined> {
      await ensureServiceWorker();
      const { prefix } = prefixFor(descriptor);
      const cache = await caches.open(CACHE_NAME);
      const cachedResp = await cache.match(`${prefix}__manifest__.json`);
      if (!cachedResp) return undefined;

      try {
        const manifest = (await cachedResp.json()) as CachedManifest;
        if (isRemotePackageManifestValid(manifest, descriptor, hostApiKey, hostApi)) {
          return importWithStyle<T>(descriptor, prefix, manifest.entry, manifest.css, cache);
        }
      } catch {}
      return undefined;
    },

    async loadBundle<T = unknown>(
      descriptor: RemotePackageDescriptor,
      bundle: VerifiedRemotePackageBundle,
      hostApiKey: string,
    ): Promise<T> {
      await ensureServiceWorker();
      const { pkgPrefix, prefix } = prefixFor(descriptor);
      const cache = await caches.open(CACHE_NAME);

      for (const [name, asset] of Object.entries(bundle.assets)) {
        await cache.put(
          `${prefix}${name}`,
          new Response(asset.bytes, { headers: { "content-type": asset.contentType } }),
        );
      }
      if (bundle.css) {
        await cache.put(
          `${prefix}__style__.css`,
          new Response(bundle.css, { headers: { "content-type": "text/css; charset=utf-8" } }),
        );
      }
      const manifest: CachedManifest = {
        entry: bundle.entry,
        revision: bundle.revision,
        hostApiKey,
        imports: bundle.imports,
        ...(bundle.css ? { css: bundle.css } : {}),
      };
      await cache.put(
        `${prefix}__manifest__.json`,
        new Response(JSON.stringify(manifest), { headers: { "content-type": "application/json" } }),
      );
      await evictStaleRevisions(cache, pkgPrefix, prefix);

      return importWithStyle<T>(descriptor, prefix, bundle.entry, bundle.css, cache);
    },
  };
}

export class WebRemotePackageClient extends RemotePackageClient {
  private readonly callerScopes = new WeakMap<RemotePackageDescriptor, EffectScope>();

  constructor(options: WebRemotePackageClientOptions = {}) {
    const callerScopes = new WeakMap<RemotePackageDescriptor, EffectScope>();
    super({
      ...options,
      loader: createWebPackageLoader(options.harnessId ?? "local", callerScopes),
    });
    this.callerScopes = callerScopes;
  }

  override load<T = unknown>(descriptor: RemotePackageDescriptor): Promise<T> {
    const callerScope = getCurrentScope();
    if (callerScope) {
      this.callerScopes.set(descriptor, callerScope);
    }
    return super.load<T>(descriptor);
  }
}

export * from "@harness/remote-package/types";

import { rm } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ExtensionService, ExtensionPackage, ExtensionProvider } from "@harness/extensions";
import { OsFsPath, type FsPath } from "@harness/fs";
import type { HarnessIdentityService, HarnessId } from "@harness/harness-identity";
import type { SqliteService } from "@harness/sqlite";
import { onScopeDispose } from "reactivity";
import { parseKimiPluginManifest } from "./manifest.ts";
import { fetchKimiMarketplace, getMarketplaceController } from "./marketplace.ts";
import type { KimiPluginRegistry } from "./registry.ts";
import { stageKimiPlugin } from "./source.ts";
import { KimiPluginSource, type KimiPluginManifest } from "./types.ts";

export interface KimiPluginSourceOptions {
  readonly directory: string;
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return Boolean(rel) && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function requireLocalRoot(root: FsPath): string {
  if (!(root instanceof OsFsPath) || root.executorId !== undefined) {
    throw new Error(`Expected a local Kimi plugin directory, got "${root.display}".`);
  }
  return root.path;
}

function toPluginPackage(
  manifest: KimiPluginManifest,
  harnessId: HarnessId,
  source: KimiPluginSource,
  fallbackIconUrl?: string,
): ExtensionPackage<KimiPluginSource> {
  return {
    id: `kimi:${manifest.id}`,
    name: source.displayName || manifest.displayName || manifest.name,
    description: manifest.description,
    version: manifest.version,
    iconUrl: source.iconUrl ?? fallbackIconUrl,
    source,
    root: OsFsPath.create({ harnessId, path: manifest.root }),
  };
}

export function registerKimiPluginSource(
  plugins: ExtensionService,
  registry: KimiPluginRegistry,
  db: SqliteService,
  identity: HarnessIdentityService,
  options: KimiPluginSourceOptions,
): void {
  const marketplace = getMarketplaceController(db);

  const provider: ExtensionProvider<KimiPluginSource> = {
    source: KimiPluginSource,
    async install(source) {
      const { manifest } = await stageKimiPlugin(
        source.location,
        options.directory,
        source.sha256sum,
      );
      return toPluginPackage(manifest, identity.id, source);
    },
    async refresh(pkg) {
      const manifest = await parseKimiPluginManifest(requireLocalRoot(pkg.root));
      return toPluginPackage(manifest, identity.id, pkg.source, pkg.iconUrl);
    },
    mount(pkg) {
      let disposed = false;
      let unregister: (() => void) | undefined;
      onScopeDispose(() => {
        disposed = true;
        unregister?.();
      });
      void parseKimiPluginManifest(requireLocalRoot(pkg.root))
        .then((manifest) => {
          if (disposed) return;
          unregister = registry.register(manifest);
        })
        .catch((error) => {
          console.error(`Failed to mount Kimi plugin "${pkg.id}":`, error);
        });
    },
    async remove(pkg) {
      if (!(pkg.root instanceof OsFsPath)) return;
      if (isInside(options.directory, pkg.root.path)) {
        await rm(pkg.root.path, { recursive: true, force: true });
      }
    },
  };

  plugins.useProvider(provider);

  const checkUpdates = async (): Promise<number> => {
    const entries = await fetchKimiMarketplace(marketplace.config.value.marketplaceUrl);
    const byId = new Map(entries.map((entry) => [entry.id.toLowerCase(), entry]));
    let updated = 0;
    for (const plugin of plugins.extensions.value) {
      if (!(plugin.source instanceof KimiPluginSource)) continue;
      const kimiId = plugin.id.startsWith("kimi:") ? plugin.id.slice("kimi:".length) : plugin.id;
      const candidate = byId.get(kimiId);
      if (!candidate?.version || candidate.version === plugin.version) continue;
      await plugins.replace(plugin.id, async () => {
        const { manifest } = await stageKimiPlugin(
          candidate.source,
          options.directory,
          candidate.sha256sum,
        );
        return toPluginPackage(
          manifest,
          identity.id,
          KimiPluginSource.create({
            location: candidate.source,
            sha256sum: candidate.sha256sum,
            displayName: candidate.displayName,
            iconUrl: candidate.iconUrl,
          }),
        );
      });
      updated += 1;
    }
    return updated;
  };

  marketplace.setUpdateChecker(checkUpdates);
  onScopeDispose(() => {
    marketplace.setUpdateChecker(undefined);
  });

  if (marketplace.config.value.autoUpdate) {
    void checkUpdates().catch(() => {});
  }
}

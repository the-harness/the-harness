import { rm } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { inject } from "@harness/di";
import { PluginService, type PluginPackage, type PluginProvider } from "@harness/plugins";
import { SqliteService } from "@harness/sqlite";
import { onScopeDispose } from "reactivity";
import { parseKimiPluginManifest } from "./manifest.ts";
import { fetchKimiMarketplace, useMarketplaceController } from "./marketplace.ts";
import { KimiPluginRegistry } from "./registry.ts";
import { stageKimiPlugin } from "./source.ts";
import { KimiPluginSource, type KimiPluginManifest } from "./types.ts";

export interface KimiPluginSourceOptions {
  readonly directory: string;
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return Boolean(rel) && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function toPluginPackage(
  manifest: KimiPluginManifest,
  source: KimiPluginSource,
  fallbackIconUrl?: string,
): PluginPackage<KimiPluginSource> {
  return {
    id: `kimi:${manifest.id}`,
    name: source.displayName || manifest.displayName || manifest.name,
    description: manifest.description,
    version: manifest.version,
    iconUrl: source.iconUrl ?? fallbackIconUrl,
    source,
    root: manifest.root,
  };
}

export function useKimiPluginSource(options: KimiPluginSourceOptions): void {
  const plugins = inject(PluginService);
  const registry = inject(KimiPluginRegistry);
  const marketplace = useMarketplaceController(inject(SqliteService));

  const provider: PluginProvider<KimiPluginSource> = {
    source: KimiPluginSource,
    async install(source) {
      const { manifest } = await stageKimiPlugin(
        source.location,
        options.directory,
        source.sha256sum,
      );
      return toPluginPackage(manifest, source);
    },
    async refresh(pkg) {
      const manifest = await parseKimiPluginManifest(pkg.root);
      return toPluginPackage(manifest, pkg.source, pkg.iconUrl);
    },
    mount(pkg) {
      let disposed = false;
      let unregister: (() => void) | undefined;
      onScopeDispose(() => {
        disposed = true;
        unregister?.();
      });
      void parseKimiPluginManifest(pkg.root)
        .then((manifest) => {
          if (disposed) return;
          unregister = registry.register(manifest);
        })
        .catch((error) => {
          console.error(`Failed to mount Kimi plugin "${pkg.id}":`, error);
        });
    },
    async remove(pkg) {
      if (isInside(options.directory, pkg.root)) {
        await rm(pkg.root, { recursive: true, force: true });
      }
    },
  };

  plugins.useProvider(provider);

  const checkUpdates = async (): Promise<number> => {
    const entries = await fetchKimiMarketplace(marketplace.config.value.marketplaceUrl);
    const byId = new Map(entries.map((entry) => [entry.id.toLowerCase(), entry]));
    let updated = 0;
    for (const plugin of plugins.plugins.value) {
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

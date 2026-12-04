import { FolderPluginSource, type PluginSource } from "./types.ts";
import { readPluginPackage, type PluginPackage } from "./package.ts";

/** Extensible interface: host-side implementation of one plugin source variant. */
export interface PluginProvider<S extends PluginSource = PluginSource> {
  readonly source: abstract new (...args: any[]) => S;
  install(source: S): Promise<PluginPackage<S>>;
  refresh?(pkg: PluginPackage<S>): Promise<PluginPackage<S>>;
  mount?(pkg: PluginPackage<S>): void;
  remove?(pkg: PluginPackage<S>): Promise<void>;
}

export const folderPluginProvider: PluginProvider<FolderPluginSource> = {
  source: FolderPluginSource,
  install: (source) => readPluginPackage(source.path, source),
  refresh: (pkg) => readPluginPackage(pkg.root, pkg.source),
};

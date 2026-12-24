import { FolderExtensionSource, type ExtensionSource } from "./types.ts";
import { readExtensionPackage, type ExtensionPackage } from "./package.ts";

/** Extensible interface: host-side implementation of one extension source variant. */
export interface ExtensionProvider<S extends ExtensionSource = ExtensionSource> {
  readonly source: abstract new (...args: any[]) => S;
  install(source: S): Promise<ExtensionPackage<S>>;
  refresh?(pkg: ExtensionPackage<S>): Promise<ExtensionPackage<S>>;
  mount?(pkg: ExtensionPackage<S>): void;
  remove?(pkg: ExtensionPackage<S>): Promise<void>;
}

export const folderExtensionProvider: ExtensionProvider<FolderExtensionSource> = {
  source: FolderExtensionSource,
  install: (source) => readExtensionPackage(source.path, source),
  refresh: (pkg) => readExtensionPackage(pkg.root, pkg.source),
};

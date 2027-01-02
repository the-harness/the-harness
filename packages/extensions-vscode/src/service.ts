import { dirname } from "node:path";
import { inject, onServiceInit } from "@harness/di";
import {
  ExtensionService,
  type ExtensionPackage,
  type ExtensionProvider,
} from "@harness/extensions";
import { OsFsPath, type FsPath } from "@harness/fs";
import { HarnessIdentityService, type HarnessId } from "@harness/harness-identity";
import { defineTable, SqliteService } from "@harness/sqlite";
import { SyncedValueHost } from "@harness/state-sync";
import { ExtensionHostService, readExtensionManifest } from "@harness/vscode-ext-host";
import { computed, onScopeDispose, shallowRef } from "reactivity";
import {
  defaultVscodeExtensionDirs,
  isBuiltinVscodeExtensionDir,
  normalizeDirectories,
  readVscodeExtensionDetails,
  readVscodeExtensionMetadata,
  resolveVscodeInstallPlan,
  scanVscodeExtensionCatalog,
  scanVscodeExtensionCatalogWithMeta,
} from "./catalog.ts";
import {
  fromHarnessVscodeExtensionId,
  toHarnessVscodeExtensionId,
  VscodeExtensionSource,
  type VscodeCatalogEntry,
  type VscodeExtensionDetails,
  type VscodeExtensionSourceConfig,
} from "./types.ts";

const vscodeConfigTable = defineTable(
  `CREATE TABLE IF NOT EXISTS vscode_extension_source_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    directories TEXT NOT NULL
  )`,
);

type VscodePackage = ExtensionPackage<VscodeExtensionSource>;

function requireLocalRoot(root: FsPath): string {
  if (!(root instanceof OsFsPath) || root.executorId !== undefined) {
    throw new Error(`Expected a local VS Code extension directory, got "${root.display}".`);
  }
  return root.path;
}

async function buildExtensionPackage(
  extensionPath: string,
  harnessId: HarnessId,
  source: VscodeExtensionSource,
): Promise<VscodePackage> {
  const manifest = await readExtensionManifest(extensionPath);
  if (!manifest) {
    throw new Error(`Could not read VS Code extension manifest at "${extensionPath}".`);
  }
  const meta = await readVscodeExtensionMetadata(manifest);
  const dependencies = meta.extensionDependencies.length
    ? Object.fromEntries(meta.extensionDependencies.map((dep) => [dep, "*"]))
    : undefined;
  return {
    id: toHarnessVscodeExtensionId(manifest.id),
    name: meta.displayName,
    description: meta.description,
    version: manifest.version,
    dependencies,
    iconUrl: meta.iconUrl,
    source:
      source.extensionId === manifest.id && source.path === manifest.extensionPath
        ? source
        : VscodeExtensionSource.create({
            extensionId: manifest.id,
            path: manifest.extensionPath,
          }),
    root: OsFsPath.create({ harnessId, path: manifest.extensionPath }),
  };
}

export class VscodeExtensionSourceService {
  private readonly extensionService = inject(ExtensionService);
  private readonly extHost = inject(ExtensionHostService);
  private readonly db = inject(SqliteService);
  private readonly identity = inject(HarnessIdentityService);
  private readonly customDirectories = shallowRef<readonly string[] | undefined>(undefined);
  readonly defaultDirectories: readonly string[] = defaultVscodeExtensionDirs();
  readonly directories = computed(() => this.customDirectories.value ?? this.defaultDirectories);
  readonly config = new SyncedValueHost<VscodeExtensionSourceConfig>(
    computed(() => ({
      directories: this.directories.value,
      defaultDirectories: this.defaultDirectories,
    })),
  );

  constructor() {
    onServiceInit(async () => {
      await this.db.ensureTable(vscodeConfigTable);
      const rows = await this.db.read<{ directories: string }>(
        "SELECT directories FROM vscode_extension_source_config WHERE id = 1",
      );
      const raw = rows[0]?.directories;
      if (!raw) return;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.every((item): item is string => typeof item === "string")) {
          this.customDirectories.value = normalizeDirectories(parsed);
        }
      } catch {
        // Ignore malformed persisted rows and fall back to defaults.
      }
    });
  }

  setDirectories(directories: readonly string[]): void {
    const normalized = normalizeDirectories(directories);
    this.db.write(
      "INSERT OR REPLACE INTO vscode_extension_source_config (id, directories) VALUES (1, ?)",
      JSON.stringify(normalized),
    );
    this.customDirectories.value = normalized;
  }

  resetDirectories(): void {
    this.db.write("DELETE FROM vscode_extension_source_config WHERE id = 1");
    this.customDirectories.value = undefined;
  }

  listCatalog(): Promise<readonly VscodeCatalogEntry[]> {
    return scanVscodeExtensionCatalog(this.directories.value);
  }

  async getDetails(id: string): Promise<VscodeExtensionDetails> {
    const targetId = (fromHarnessVscodeExtensionId(id) ?? id).trim().toLowerCase();
    const installed = this.extensionService.extensions.value.find(
      (item) =>
        item.source instanceof VscodeExtensionSource &&
        item.source.extensionId.toLowerCase() === targetId,
    );
    if (installed && installed.source instanceof VscodeExtensionSource) {
      const manifest = await readExtensionManifest(installed.source.path);
      if (manifest) {
        return readVscodeExtensionDetails(
          manifest,
          isBuiltinVscodeExtensionDir(dirname(manifest.extensionPath)),
        );
      }
    }

    const catalog = await this.listCatalog();
    const entry = catalog.find((item) => item.id.toLowerCase() === targetId);
    if (entry) {
      const manifest = await readExtensionManifest(entry.path);
      if (manifest) {
        return readVscodeExtensionDetails(manifest, entry.isBuiltin);
      }
    }

    throw new Error(`VS Code extension "${id}" was not found.`);
  }

  async install(id: string): Promise<readonly string[]> {
    const { entries: catalog, grammarMeta } = await scanVscodeExtensionCatalogWithMeta(
      this.directories.value,
    );
    const byId = new Map(catalog.map((entry) => [entry.id.toLowerCase(), entry]));
    const plan = resolveVscodeInstallPlan(
      id,
      byId,
      (depId) => this.extHost.hasExtension(depId),
      grammarMeta,
    );
    const installedIds: string[] = [];

    for (const entry of plan) {
      const harnessId = toHarnessVscodeExtensionId(entry.id);
      const existing = this.extensionService.extensions.value.find((item) => item.id === harnessId);
      if (existing) {
        if (!existing.enabled) {
          await this.extensionService.enable(existing.id);
        }
        installedIds.push(existing.id);
        continue;
      }
      const installed = await this.extensionService.install(
        VscodeExtensionSource.create({
          extensionId: entry.id,
          path: entry.path,
        }),
      );
      installedIds.push(installed.id);
    }

    return installedIds;
  }

  createProvider(): ExtensionProvider<VscodeExtensionSource> {
    return {
      source: VscodeExtensionSource,
      install: (source) => buildExtensionPackage(source.path, this.identity.id, source),
      refresh: async (pkg) => {
        try {
          return await buildExtensionPackage(requireLocalRoot(pkg.root), this.identity.id, pkg.source);
        } catch {
          const catalog = await this.listCatalog();
          const entry = catalog.find(
            (item) => item.id.toLowerCase() === pkg.source.extensionId.toLowerCase(),
          );
          if (!entry) {
            throw new Error(
              `VS Code extension "${pkg.source.extensionId}" is no longer available in configured directories.`,
            );
          }
          return buildExtensionPackage(entry.path, this.identity.id, pkg.source);
        }
      },
      mount: (pkg) => {
        let disposed = false;
        let registeredId: string | undefined;
        onScopeDispose(() => {
          disposed = true;
          if (registeredId) {
            void this.extHost.unregisterExtension(registeredId).catch((error) => {
              console.error(`Failed to unregister VS Code extension "${pkg.id}":`, error);
            });
          }
        });
        void readExtensionManifest(requireLocalRoot(pkg.root))
          .then(async (manifest) => {
            if (disposed || !manifest) return;
            await this.extHost.registerExtension(manifest);
            if (disposed) {
              await this.extHost.unregisterExtension(manifest.id);
              return;
            }
            registeredId = manifest.id;
          })
          .catch((error) => {
            console.error(`Failed to mount VS Code extension "${pkg.id}":`, error);
          });
      },
    };
  }
}

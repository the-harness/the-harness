import { randomUUID } from "node:crypto";
import { CurrentScope, inject, onServiceInit, OrderedList } from "@harness/di";
import type { FsPath } from "@harness/fs";
import { ModuleLoaderService } from "@harness/module-loader";
import { SqliteService } from "@harness/sqlite";
import { extensionsTable } from "./schema.ts";
import { deserializeValue, serializeValue } from "@harness/variants";
import { computed, getCurrentScope, onScopeDispose, shallowReactive } from "reactivity";
import type { ExtensionModule, ExtensionInfo, ExtensionSource } from "./types.ts";
import { loadExtensionEntries, type ExtensionEntryLoader, type ExtensionPackage } from "./package.ts";
import { folderExtensionProvider, type ExtensionProvider } from "./provider.ts";

export interface ExtensionServiceOptions {
  readonly entries?: Readonly<Record<`./${string}`, ExtensionEntryLoader>>;
}

interface Installation {
  package: ExtensionPackage;
  enabled: boolean;
}

interface ExtensionRecord extends Installation {
  active?: ActiveExtension;
  state: ExtensionInfo["state"];
  error?: string;
}

interface ActiveEntries {
  readonly revision: string;
  readonly root: FsPath;
  readonly values: ReadonlyMap<string, unknown>;
}

interface ActiveExtension {
  readonly definition: ExtensionModule;
  readonly stop: () => void;
  readonly entries?: ActiveEntries;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readDefinition(exports: unknown): ExtensionModule {
  if (typeof exports !== "object" || exports === null) throw new Error("Invalid extension module.");
  const definition = exports as ExtensionModule;
  if (typeof definition.setup !== "function") {
    throw new Error("Export a setup function from the extension entry.");
  }
  return definition;
}

function activate(setup: ExtensionModule["setup"]): void {
  const result: unknown = setup();
  if (result && typeof (result as PromiseLike<unknown>).then === "function") {
    void Promise.resolve(result).catch(() => {});
    throw new Error("Extension setup must be synchronous.");
  }
}

function stopActive(active: ActiveExtension | undefined): void {
  try {
    active?.stop();
  } catch (error) {
    console.error("Extension cleanup failed:", error);
  }
}

export class ExtensionService {
  private readonly owner = inject(CurrentScope);
  private readonly db = inject(SqliteService);
  private readonly loader = inject(ModuleLoaderService);
  private readonly providers = new OrderedList<ExtensionProvider>([folderExtensionProvider]);
  private readonly records = shallowReactive(new Map<string, ExtensionRecord>());
  readonly extensions = computed<readonly ExtensionInfo[]>(() =>
    [...this.records.values()].map((record) => this.info(record)),
  );
  private tail: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly options: ExtensionServiceOptions = {}) {
    onServiceInit(async () => {
      await this.db.ensureTable(extensionsTable);
      for (const row of await this.db.read<{ installation: string }>("SELECT installation FROM extensions ORDER BY rowid")) {
        const installation = deserializeValue(JSON.parse(row.installation)) as Installation;
        this.records.set(installation.package.id, shallowReactive<ExtensionRecord>({
          ...installation,
          state: installation.enabled ? "loading" : "disabled",
        }));
      }
      this.loadPending();
    });
    onScopeDispose(() => {
      this.disposed = true;
      for (const record of this.records.values()) this.stop(record);
    });
  }

  useProvider<S extends ExtensionSource>(provider: ExtensionProvider<S>): void {
    if (getCurrentScope()?.active !== true) {
      throw new Error("useProvider() requires an active EffectScope");
    }
    if (this.providers.values.some((existing) => existing.source === provider.source)) {
      throw new Error(`Extension provider for '${provider.source.name}' is already registered`);
    }
    this.providers.add(provider as unknown as ExtensionProvider);
    this.loadPending();
  }

  readEntry(subpath: string, revision: string): unknown {
    for (const { active } of this.records.values()) {
      if (active?.entries?.revision === revision) return active.entries.values.get(subpath);
    }
    return undefined;
  }

  install(source: ExtensionSource): Promise<ExtensionInfo> {
    return this.enqueue(async () => {
      const provider = this.provider(source);
      const pkg = await provider.install(source);
      const installed = this.records.get(pkg.id);
      if (installed) {
        await this.release(pkg);
        return this.info(installed);
      }
      const record = shallowReactive<ExtensionRecord>({ package: pkg, enabled: true, state: "loading" });
      this.save(record);
      this.records.set(pkg.id, record);
      await this.operation(record, () => this.swap(record, pkg));
      return this.info(record);
    });
  }

  enable(id: string): Promise<void> {
    return this.enqueue(async () => {
      const record = this.get(id);
      if (record.enabled && record.active) return;
      await this.operation(record, () => this.swap(record, this.refreshed(record)));
    });
  }

  disable(id: string): Promise<void> {
    return this.enqueue(async () => {
      const record = this.get(id);
      if (!record.enabled && !record.active) return;
      await this.operation(record, async () => {
        this.save({ ...record, enabled: false });
        record.enabled = false;
        this.stop(record);
      });
    });
  }

  refresh(id: string): Promise<void> {
    return this.replace(id, (pkg) => this.provider(pkg.source).refresh?.(pkg) ?? Promise.resolve(pkg));
  }

  replace(id: string, next: (pkg: ExtensionPackage) => Promise<ExtensionPackage>): Promise<void> {
    return this.enqueue(async () => {
      const record = this.get(id);
      const previous = record.package;
      await this.operation(record, async () => {
        const candidate = await next(previous);
        const moved = !candidate.root.equals(previous.root);
        try {
          if (record.enabled) {
            await this.swap(record, candidate);
          } else {
            if (candidate.id !== previous.id) throw new Error("The package name changed. Install it as a new extension.");
            this.save({ package: candidate, enabled: false });
            record.package = candidate;
          }
        } catch (error) {
          if (moved) await this.release(candidate);
          throw error;
        }
        if (moved) await this.release(previous);
      });
    });
  }

  uninstall(id: string): Promise<void> {
    return this.enqueue(async () => {
      const record = this.get(id);
      await this.operation(record, async () => {
        this.db.write("DELETE FROM extensions WHERE id = ?", id);
        this.stop(record);
        this.records.delete(id);
        await this.release(record.package);
      });
    });
  }

  private async swap(record: ExtensionRecord, candidate: ExtensionPackage | Promise<ExtensionPackage>) {
    const pkg = await candidate;
    if (pkg.id !== record.package.id) throw new Error("The package name changed. Install it as a new extension.");
    const provider = this.provider(pkg.source);
    let entries: ActiveEntries | undefined;
    let definition: ExtensionModule;
    if (provider.mount) {
      const mount = provider.mount.bind(provider);
      definition = { setup: () => mount(pkg) };
    } else {
      if (!pkg.entry) throw new Error("Extension package is missing an entry point.");
      const values = this.options.entries && await loadExtensionEntries(pkg.root, this.options.entries);
      entries = values?.size ? { revision: randomUUID(), root: pkg.root, values } : undefined;
      definition = readDefinition(await this.loader.load(pkg.entry));
    }
    if (this.disposed) throw new Error("Extension host stopped.");
    const previous = record.active;
    stopActive(previous);
    let active: ActiveExtension | undefined;
    try {
      active = this.mount(pkg.id, definition, entries);
      this.save({ package: pkg, enabled: true });
      record.package = pkg;
      record.enabled = true;
      record.active = active;
    } catch (error) {
      stopActive(active);
      if (previous) {
        try {
          record.active = this.mount(pkg.id, previous.definition, previous.entries);
        } catch (restoreError) {
          record.active = undefined;
          throw new Error(`${message(error)} Previous version could not be restored: ${message(restoreError)}`);
        }
      }
      throw error;
    }
  }

  private mount(id: string, definition: ExtensionModule, entries: ActiveEntries | undefined): ActiveExtension {
    const scope = this.owner.createChild({ id: `extension:${id}` });
    try {
      scope.setup(() => {
        if (entries) {
          for (const [subpath, value] of entries.values) {
            this.options.entries?.[subpath as `./${string}`]?.mount?.(id, value, entries.revision, entries.root);
          }
        }
        activate(definition.setup);
      });
      return { definition, stop: () => scope.dispose(), entries };
    } catch (error) {
      scope.dispose();
      throw error;
    }
  }

  private stop(record: ExtensionRecord): void {
    const active = record.active;
    record.active = undefined;
    stopActive(active);
  }

  private async operation(record: ExtensionRecord, task: () => Promise<void>): Promise<void> {
    record.state = "loading";
    record.error = undefined;
    try {
      await task();
      record.state = record.enabled ? "enabled" : "disabled";
    } catch (error) {
      record.error = message(error);
      record.state = "failed";
      throw error;
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.tail.then(() => {
      if (this.disposed) throw new Error("Extension host stopped.");
      return task();
    });
    this.tail = operation.then(() => {}, () => {});
    return operation;
  }

  private loadPending(): void {
    void this.enqueue(async () => {
      for (const record of this.records.values()) {
        if (this.disposed) return;
        if (!record.enabled || record.active || record.state !== "loading") continue;
        if (!this.providers.values.some((p) => record.package.source instanceof p.source)) continue;
        await this.operation(record, () => this.swap(record, this.refreshed(record))).catch(() => {});
      }
    }).catch(() => {});
  }

  private provider(source: ExtensionSource): ExtensionProvider {
    for (const provider of this.providers.values) {
      if (source instanceof provider.source) return provider;
    }
    throw new Error(`This host does not support ${source.label()} extensions.`);
  }

  private refreshed(record: ExtensionRecord): ExtensionPackage | Promise<ExtensionPackage> {
    const pkg = record.package;
    return this.provider(pkg.source).refresh?.(pkg) ?? pkg;
  }

  private get(id: string): ExtensionRecord {
    const record = this.records.get(id);
    if (!record) throw new Error(`Unknown extension: ${id}`);
    return record;
  }

  private save({ package: pkg, enabled }: Installation): void {
    this.db.write("INSERT INTO extensions (id, installation) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET installation = excluded.installation",
      pkg.id, JSON.stringify(serializeValue({ package: pkg, enabled })),);
  }

  private async release(pkg: ExtensionPackage): Promise<void> {
    const provider = this.provider(pkg.source);
    if (!provider.remove) return;
    await this.db.flush();
    await provider.remove(pkg);
  }

  private info({ package: pkg, state, enabled, active, error }: ExtensionRecord): ExtensionInfo {
    const entries = active?.entries;
    return {
      id: pkg.id, name: pkg.name, description: pkg.description, version: pkg.version,
      dependencies: pkg.dependencies, iconUrl: pkg.iconUrl, source: pkg.source,
      state, enabled, error,
      activeVersion: active ? pkg.version : undefined,
      activeEntries: entries && Object.fromEntries(
        Array.from(entries.values.keys(), (subpath) => [subpath, entries.revision]),
      ),
    };
  }
}

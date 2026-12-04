import { randomUUID } from "node:crypto";
import { CurrentScope, inject } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { deserializeValue, serializeValue } from "@harness/variants";
import { computed, getCurrentScope, onScopeDispose, shallowReactive } from "reactivity";
import type { PluginModule, PluginInfo, PluginSource } from "./types.ts";
import { loadPluginEntries, type PluginEntryLoader, type PluginPackage } from "./package.ts";
import { folderPluginProvider, type PluginProvider } from "./provider.ts";

export interface PluginServiceOptions {
  readonly load: (entry: string, root: string) => Promise<unknown>;
  readonly entries?: Readonly<Record<`./${string}`, PluginEntryLoader>>;
}

interface Installation {
  package: PluginPackage;
  enabled: boolean;
}

interface PluginRecord extends Installation {
  active?: ActivePlugin;
  state: PluginInfo["state"];
  error?: string;
}

interface ActiveEntries {
  readonly revision: string;
  readonly values: ReadonlyMap<string, unknown>;
}

interface ActivePlugin {
  readonly definition: PluginModule;
  readonly stop: () => void;
  readonly entries?: ActiveEntries;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readDefinition(exports: unknown): PluginModule {
  if (typeof exports !== "object" || exports === null) throw new Error("Invalid plugin module.");
  const definition = exports as PluginModule;
  if (typeof definition.setup !== "function") {
    throw new Error("Export a setup function from the plugin entry.");
  }
  return definition;
}

function activate(setup: PluginModule["setup"]): void {
  const result: unknown = setup();
  if (result && typeof (result as PromiseLike<unknown>).then === "function") {
    void Promise.resolve(result).catch(() => {});
    throw new Error("Plugin setup must be synchronous.");
  }
}

function stopActive(active: ActivePlugin | undefined): void {
  try {
    active?.stop();
  } catch (error) {
    console.error("Plugin cleanup failed:", error);
  }
}

export class PluginService {
  private readonly owner = inject(CurrentScope);
  private readonly db = inject(SqliteService);
  private readonly providers = shallowReactive(new Set<PluginProvider>([folderPluginProvider]));
  private readonly records = shallowReactive(new Map<string, PluginRecord>());
  readonly plugins = computed<readonly PluginInfo[]>(() =>
    [...this.records.values()].map((record) => this.info(record)),
  );
  private tail: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly options: PluginServiceOptions) {
    this.db.createTable("plugins", "id TEXT PRIMARY KEY, installation TEXT NOT NULL");
    for (const row of this.db.read<{ installation: string }>("SELECT installation FROM plugins ORDER BY rowid")) {
      const installation = deserializeValue(JSON.parse(row.installation)) as Installation;
      this.records.set(installation.package.id, shallowReactive<PluginRecord>({
        ...installation,
        state: installation.enabled ? "loading" : "disabled",
      }));
    }
    // Queued after the synchronous setup that constructs this service, so its providers are registered.
    void this.enqueue(async () => {
      for (const record of this.records.values()) {
        if (!record.enabled || this.disposed) continue;
        await this.operation(record, () => this.swap(record, this.refreshed(record))).catch(() => {});
      }
    }).catch(() => {});
    onScopeDispose(() => {
      this.disposed = true;
      for (const record of this.records.values()) this.stop(record);
    });
  }

  useProvider<S extends PluginSource>(provider: PluginProvider<S>): void {
    if (getCurrentScope()?.active !== true) {
      throw new Error("useProvider() requires an active EffectScope");
    }
    const entry = provider as unknown as PluginProvider;
    this.providers.add(entry);
    onScopeDispose(() => this.providers.delete(entry));
  }

  readEntry(subpath: string, revision: string): unknown {
    for (const { active } of this.records.values()) {
      if (active?.entries?.revision === revision) return active.entries.values.get(subpath);
    }
    return undefined;
  }

  install(source: PluginSource): Promise<PluginInfo> {
    return this.enqueue(async () => {
      const provider = this.provider(source);
      const pkg = await provider.install(source);
      const installed = this.records.get(pkg.id);
      if (installed) {
        await this.release(pkg);
        return this.info(installed);
      }
      const record = shallowReactive<PluginRecord>({ package: pkg, enabled: true, state: "loading" });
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

  replace(id: string, next: (pkg: PluginPackage) => Promise<PluginPackage>): Promise<void> {
    return this.enqueue(async () => {
      const record = this.get(id);
      const previous = record.package;
      await this.operation(record, async () => {
        const candidate = await next(previous);
        const moved = candidate.root !== previous.root;
        try {
          if (record.enabled) {
            await this.swap(record, candidate);
          } else {
            if (candidate.id !== previous.id) throw new Error("The package name changed. Install it as a new plugin.");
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
        this.db.write(() => [["DELETE FROM plugins WHERE id = ?", id]]);
        this.stop(record);
        this.records.delete(id);
        await this.release(record.package);
      });
    });
  }

  private async swap(record: PluginRecord, candidate: PluginPackage | Promise<PluginPackage>) {
    const pkg = await candidate;
    if (pkg.id !== record.package.id) throw new Error("The package name changed. Install it as a new plugin.");
    const provider = this.provider(pkg.source);
    let entries: ActiveEntries | undefined;
    let definition: PluginModule;
    if (provider.mount) {
      const mount = provider.mount.bind(provider);
      definition = { setup: () => mount(pkg) };
    } else {
      if (!pkg.entry) throw new Error("Plugin package is missing an entry point.");
      const values = this.options.entries && await loadPluginEntries(pkg.root, this.options.entries);
      entries = values?.size ? { revision: randomUUID(), values } : undefined;
      definition = readDefinition(await this.options.load(pkg.entry, pkg.root));
    }
    if (this.disposed) throw new Error("Plugin host stopped.");
    const previous = record.active;
    stopActive(previous);
    let active: ActivePlugin | undefined;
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

  private mount(id: string, definition: PluginModule, entries: ActiveEntries | undefined): ActivePlugin {
    const scope = this.owner.createChild({ id: `plugin:${id}` });
    try {
      scope.setup(() => activate(definition.setup));
      return { definition, stop: () => scope.dispose(), entries };
    } catch (error) {
      scope.dispose();
      throw error;
    }
  }

  private stop(record: PluginRecord): void {
    const active = record.active;
    record.active = undefined;
    stopActive(active);
  }

  private async operation(record: PluginRecord, task: () => Promise<void>): Promise<void> {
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
      if (this.disposed) throw new Error("Plugin host stopped.");
      return task();
    });
    this.tail = operation.then(() => {}, () => {});
    return operation;
  }

  private provider(source: PluginSource): PluginProvider {
    for (const provider of this.providers) {
      if (source instanceof provider.source) return provider;
    }
    throw new Error(`This host does not support ${source.label()} plugins.`);
  }

  private refreshed(record: PluginRecord): PluginPackage | Promise<PluginPackage> {
    const pkg = record.package;
    return this.provider(pkg.source).refresh?.(pkg) ?? pkg;
  }

  private get(id: string): PluginRecord {
    const record = this.records.get(id);
    if (!record) throw new Error(`Unknown plugin: ${id}`);
    return record;
  }

  private save({ package: pkg, enabled }: Installation): void {
    this.db.write(() => [[
      "INSERT INTO plugins (id, installation) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET installation = excluded.installation",
      pkg.id, JSON.stringify(serializeValue({ package: pkg, enabled })),
    ]]);
  }

  private async release(pkg: PluginPackage): Promise<void> {
    const provider = this.provider(pkg.source);
    if (!provider.remove) return;
    await this.db.flush();
    await provider.remove(pkg);
  }

  private info({ package: pkg, state, enabled, active, error }: PluginRecord): PluginInfo {
    const entries = active?.entries;
    return {
      id: pkg.id, name: pkg.name, description: pkg.description, version: pkg.version,
      iconUrl: pkg.iconUrl, source: pkg.source, state, enabled, error,
      activeVersion: active ? pkg.version : undefined,
      activeEntries: entries && Object.fromEntries(
        Array.from(entries.values.keys(), (subpath) => [subpath, entries.revision]),
      ),
    };
  }
}

import { brand } from "@harness/brand";
import { CurrentScope, inject, onServiceInit, OrderedMap, type Scope } from "@harness/di";
import type { ModelProviderId } from "@harness/model";
import { SqliteService } from "@harness/sqlite";
import { providerManagerTable } from "./schema.ts";
import { computed, getCurrentScope, onScopeDispose, shallowReactive, shallowRef, type ComputedRef, type ShallowRef } from "reactivity";
import type { z } from "zod";
import {
  ConfiguredProviderInfoSchema,
  SaveProviderInputSchema,
  type ConfiguredProviderInfo,
  type ProviderTypeInfo,
  type SaveProviderInput,
} from "./contract.ts";

/** Extensible interface: registered by a provider package to declare its config schema and startup. */
export interface ProviderDefinition<TConfig = any> {
  readonly type: string;
  readonly name: string;
  readonly schema: z.ZodType<TConfig>;
  setup(config: ComputedRef<TConfig>, id: ModelProviderId): void;
}

interface ProviderRecord {
  readonly info: ShallowRef<ConfiguredProviderInfo>;
  scope?: Scope;
  definition?: ProviderDefinition;
}

export class ProviderManagerService {
  private readonly owner = inject(CurrentScope);
  private readonly sqlite = inject(SqliteService);
  private readonly definitions = new OrderedMap<string, ProviderDefinition>();
  private readonly records = shallowReactive(new Map<ModelProviderId, ProviderRecord>());

  readonly types = computed<readonly ProviderTypeInfo[]>(() =>
    [...this.definitions.values()].map(({ type, name }) => ({ type, name })),
  );

  readonly providers = computed<readonly ConfiguredProviderInfo[]>(() =>
    [...this.records.values()].map((record) => record.info.value),
  );

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.ensureTable(providerManagerTable);
      for (const { data } of await this.sqlite.read<{ data: string }>(
        "SELECT data FROM provider_manager ORDER BY rowid",
      )) {
        const info = ConfiguredProviderInfoSchema.parse(JSON.parse(data));
        const record: ProviderRecord = { info: shallowRef(info) };
        this.records.set(info.id, record);
        this.reconcile(record);
      }
    });
    onScopeDispose(() => {
      for (const record of this.records.values()) {
        record.scope?.dispose();
      }
      this.records.clear();
    });
  }

  private definitionOf(type: string): ProviderDefinition | undefined {
    return this.definitions.get(type);
  }

  use<TConfig>(definition: ProviderDefinition<TConfig>): void {
    if (getCurrentScope()?.active !== true) {
      throw new Error("use() requires an active EffectScope");
    }
    if (this.definitions.has(definition.type)) {
      throw new Error(`Provider type '${definition.type}' is already registered`);
    }
    this.definitions.set(definition.type, definition as ProviderDefinition);
    this.reconcileAll();
    onScopeDispose(() => {
      this.definitions.delete(definition.type);
      this.reconcileAll();
    });
  }

  save(input: SaveProviderInput): ConfiguredProviderInfo {
    const parsed = SaveProviderInputSchema.parse(input);
    const definition = this.definitionOf(parsed.type);
    if (!definition) {
      throw new Error(`Unknown provider type: ${parsed.type}`);
    }
    const config = definition.schema.parse(parsed.config) as Record<string, unknown>;
    const id = parsed.id ?? brand<ModelProviderId>(`${parsed.type}:${crypto.randomUUID()}`);
    const existing = this.records.get(id);
    if (parsed.revision !== undefined) {
      if (!existing || existing.info.value.revision !== parsed.revision) {
        throw new Error("This provider changed. Reopen it to load the latest settings.");
      }
    } else if (existing) {
      throw new Error(`A provider with the ID '${id}' already exists.`);
    }

    const next: ConfiguredProviderInfo = {
      id,
      type: parsed.type,
      name: parsed.name,
      config,
      revision: crypto.randomUUID(),
    };
    this.sqlite.write(
      `INSERT INTO provider_manager (id, data) VALUES (?, ?)
        ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
      id,
      JSON.stringify(next),
    );
    if (existing) {
      existing.info.value = next;
      this.reconcile(existing);
    } else {
      const record: ProviderRecord = { info: shallowRef(next) };
      this.records.set(id, record);
      this.reconcile(record);
    }
    return next;
  }

  remove(id: ModelProviderId, revision: string): void {
    const existing = this.records.get(id);
    if (!existing || existing.info.value.revision !== revision) {
      throw new Error("This provider changed. Reopen it to load the latest settings.");
    }
    this.sqlite.write("DELETE FROM provider_manager WHERE id = ?", id);
    this.records.delete(id);
    existing.scope?.dispose();
  }

  private reconcileAll(): void {
    for (const record of this.records.values()) {
      this.reconcile(record);
    }
  }

  private createMountedScope(info: ShallowRef<ConfiguredProviderInfo>, definition: ProviderDefinition): Scope {
    const current = info.value;
    const scope = this.owner.createChild({ id: `provider-manager:${current.id}` });
    const config = computed(() => definition.schema.parse(info.value.config));
    try {
      scope.setup(() => definition.setup(config, current.id));
    } catch (error) {
      scope.dispose();
      throw error;
    }
    return scope;
  }

  mountExternal(info: ShallowRef<ConfiguredProviderInfo>): Scope | undefined {
    const current = info.value;
    const definition = this.definitionOf(current.type);
    if (!definition) return undefined;
    if (!definition.schema.safeParse(current.config).success) return undefined;
    return this.createMountedScope(info, definition);
  }

  private reconcile(record: ProviderRecord): void {
    const info = record.info.value;
    const definition = this.definitionOf(info.type);
    if (definition === record.definition) return;
    record.scope?.dispose();
    record.scope = undefined;
    record.definition = definition;
    if (!definition) return;

    const parsed = definition.schema.safeParse(info.config);
    if (!parsed.success) return;

    record.scope = this.createMountedScope(record.info, definition);
  }
}

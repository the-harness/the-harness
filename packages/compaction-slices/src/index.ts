import type { Context, ContextEntry } from "@harness/context";
import { onServiceInit, optionalInject } from "@harness/di";
import { ModelUsageSource } from "@harness/model";
import { SqliteService } from "@harness/sqlite";
import { deserializeValue, serializeValue, variant } from "@harness/variants";
import { z } from "zod";
import { compactionSlicesTable } from "./schema.ts";

@variant("core:compaction:usage-source")
export class CompactionUsageSource extends ModelUsageSource.withFields({
  strategy: z.string().optional(),
}) {

  override get label(): string {
    return this.strategy ? `Compaction (${this.strategy})` : "Compaction";
  }
}

interface SharedStore {
  readonly cache: Map<string, unknown>;
  ready?: Promise<void>;
}

const stores = new WeakMap<SqliteService, SharedStore>();

function getSharedStore(sqlite: SqliteService): SharedStore {
  let store = stores.get(sqlite);
  if (!store) {
    store = { cache: new Map() };
    stores.set(sqlite, store);
  }
  return store;
}

export class CompactionSliceTable<T> {
  private readonly sqlite = optionalInject(SqliteService);
  private readonly cache: Map<string, unknown>;

  constructor(private readonly namespace: string, private readonly schema: z.ZodType<T>) {
    if (this.sqlite) {
      const sqlite = this.sqlite;
      const store = getSharedStore(sqlite);
      this.cache = store.cache;
      onServiceInit(async () => {
        store.ready ??= sqlite.ensureTable(compactionSlicesTable);
        await store.ready;
      });
    } else {
      this.cache = new Map();
    }
  }

  async get(batchId: string): Promise<T | undefined> {
    const cacheKey = `${this.namespace}\0${batchId}`;
    if (this.cache.has(cacheKey)) {
      return this.cache.get(cacheKey) as T | undefined;
    }
    if (!this.sqlite) return undefined;
    const rows = await this.sqlite.read<{ readonly payload: string }>(
      "SELECT payload FROM compaction_slices WHERE node_id = ? AND namespace = ?",
      batchId,
      this.namespace,
    );
    const raw = rows[0]?.payload;
    if (raw === undefined) {
      this.cache.set(cacheKey, undefined);
      return undefined;
    }
    const parsed = this.schema.safeParse(deserializeValue(JSON.parse(raw)));
    const slice = parsed.success ? parsed.data : undefined;
    this.cache.set(cacheKey, slice);
    return slice;
  }

  set(batchId: string, slice: T): void {
    this.cache.set(`${this.namespace}\0${batchId}`, slice);
    this.sqlite?.write(
      `INSERT INTO compaction_slices (node_id, namespace, payload) VALUES (?, ?, ?)
       ON CONFLICT(node_id, namespace) DO UPDATE SET payload = excluded.payload`,
      batchId,
      this.namespace,
      JSON.stringify(serializeValue(slice)),
    );
  }
}

export interface SliceWindow<T> {
  readonly slice: T | undefined;
  readonly sliceEntry: ContextEntry | undefined;
  readonly tailEntries: readonly ContextEntry[]; // committed entries after the slice, oldest first
}

// Reads backwards from upToIndex until an entry with a usable slice; that slice replaces the entry
// and everything before it.
export async function readSliceWindow<T>(
  context: Context,
  slices: CompactionSliceTable<T>,
  upToIndex: number = context.length - 1,
  accept: (slice: T, entry: ContextEntry) => boolean = () => true,
): Promise<SliceWindow<T>> {
  const tailEntries: ContextEntry[] = [];
  if (upToIndex >= 0) {
    for await (const entry of context.readBackward({ before: upToIndex + 1 })) {
      const found = await slices.get(entry.message.id);
      if (found !== undefined && accept(found, entry)) {
        return { slice: found, sliceEntry: entry, tailEntries: tailEntries.reverse() };
      }
      tailEntries.push(entry);
    }
  }
  return { slice: undefined, sliceEntry: undefined, tailEntries: tailEntries.reverse() };
}

import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { shallowReactive } from "reactivity";
import type { ConfigStreamEvent } from "./contract.ts";
import { configEntriesTable } from "./schema.ts";
export { Config, DEFAULT_STAGE_ORDER, type ConfigStage } from "./configuration.ts";

interface ConfigEntryRow {
  readonly bucket: string;
  readonly key: string;
  readonly value: string;
}

type BucketListener = (event: ConfigStreamEvent) => void;

export class ConfigStoreService {
  private readonly sqlite = inject(SqliteService);
  private readonly rawBuckets = new Map<string, Map<string, unknown>>();
  private readonly publicBuckets = new Map<string, Map<string, unknown>>();
  private readonly listeners = new Map<string, Set<BucketListener>>();

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.ensureTable(configEntriesTable);
      const rows = await this.sqlite.read<ConfigEntryRow>(
        "SELECT bucket, key, value FROM config_entries",
      );
      for (const row of rows) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(row.value);
        } catch {
          continue;
        }
        this.rawBucket(row.bucket).set(row.key, parsed);
      }
      for (const [name, bucketListeners] of this.listeners) {
        const entries = [...this.rawBucket(name).entries()];
        for (const listener of bucketListeners) {
          listener({ type: "snapshot", entries });
        }
      }
    });
  }

  private rawBucket(name: string): Map<string, unknown> {
    let raw = this.rawBuckets.get(name);
    if (!raw) {
      raw = shallowReactive(new Map<string, unknown>());
      this.rawBuckets.set(name, raw);
    }
    return raw;
  }

  private emit(name: string, event: ConfigStreamEvent): void {
    const set = this.listeners.get(name);
    if (!set) return;
    for (const listener of set) listener(event);
  }

  bucket(name: string): Map<string, unknown> {
    let wrapped = this.publicBuckets.get(name);
    if (wrapped) return wrapped;
    const raw = this.rawBucket(name);
    wrapped = new Proxy(raw, {
      get: (target, prop, receiver) => {
        if (prop === "set") {
          return (key: string, value: unknown) => {
            if (value === undefined) {
              if (target.has(key)) {
                this.sqlite.write(
                  "DELETE FROM config_entries WHERE bucket = ? AND key = ?",
                  name,
                  key,
                );
                target.delete(key);
                this.emit(name, { type: "delete", key });
              }
              return wrapped!;
            }
            const serialized = JSON.stringify(value);
            if (serialized === undefined) return wrapped!;
            this.sqlite.write(
              "INSERT INTO config_entries (bucket, key, value) VALUES (?, ?, ?) ON CONFLICT(bucket, key) DO UPDATE SET value = excluded.value",
              name,
              key,
              serialized,
            );
            target.set(key, value);
            this.emit(name, { type: "set", key, value });
            return wrapped!;
          };
        }
        if (prop === "delete") {
          return (key: string) => {
            const existed = target.has(key);
            if (existed) {
              this.sqlite.write(
                "DELETE FROM config_entries WHERE bucket = ? AND key = ?",
                name,
                key,
              );
              target.delete(key);
              this.emit(name, { type: "delete", key });
            }
            return existed;
          };
        }
        if (prop === "clear") {
          return () => {
            if (target.size === 0) return;
            this.sqlite.write("DELETE FROM config_entries WHERE bucket = ?", name);
            target.clear();
            this.emit(name, { type: "clear" });
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    this.publicBuckets.set(name, wrapped);
    return wrapped;
  }

  subscribe(name: string, listener: BucketListener): () => void {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(name);
    };
  }

  snapshot(name: string): readonly (readonly [string, unknown])[] {
    return [...this.rawBucket(name).entries()];
  }
}

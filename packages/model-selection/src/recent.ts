import { inject, onServiceInit } from "@harness/di";
import { defineTable, SqliteService } from "@harness/sqlite";
import { computed, shallowRef } from "reactivity";

export type RecentModelRef = Readonly<{ provider: string; id: string }>;

interface RecentModelRow extends RecentModelRef {
  readonly seq: number;
}

export const modelRecentUsageTable = defineTable(`
CREATE TABLE model_recent_usage (
  provider TEXT NOT NULL,
  id TEXT NOT NULL,
  used_at INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (provider, id)
);
`);

function modelKey(model: RecentModelRef): string {
  return JSON.stringify([model.provider, model.id]);
}

export class RecentModelsService {
  private readonly sqlite = inject(SqliteService);
  private readonly records = shallowRef<readonly RecentModelRef[]>([]);
  private nextSeq = 1;
  readonly models = computed(() => this.records.value);

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.ensureTable(modelRecentUsageTable);
      const rows = await this.sqlite.read<RecentModelRow>(
        "SELECT provider, id, seq FROM model_recent_usage ORDER BY used_at DESC, seq DESC",
      );
      let maxSeq = 0;
      const loaded: RecentModelRef[] = [];
      for (const row of rows) {
        if (row.seq > maxSeq) maxSeq = row.seq;
        loaded.push({ provider: row.provider, id: row.id });
      }
      this.nextSeq = maxSeq + 1;
      this.records.value = loaded;
    });
  }

  record(model: RecentModelRef): void {
    if (!model.provider || !model.id) return;
    const seq = this.nextSeq++;
    const usedAt = Date.now();
    this.sqlite.write(
      "INSERT INTO model_recent_usage (provider, id, used_at, seq) VALUES (?, ?, ?, ?) ON CONFLICT(provider, id) DO UPDATE SET used_at = excluded.used_at, seq = excluded.seq",
      model.provider,
      model.id,
      usedAt,
      seq,
    );
    const current = this.records.value;
    const head = current[0];
    if (head && head.provider === model.provider && head.id === model.id) return;
    this.records.value = [
      { provider: model.provider, id: model.id },
      ...current.filter((item) => !(item.provider === model.provider && item.id === model.id)),
    ];
  }
}

export function sortModelsByRecent<T extends RecentModelRef>(
  models: readonly T[],
  recent: readonly RecentModelRef[] | undefined,
): readonly T[] {
  if (!recent?.length || models.length <= 1) return models;
  const rank = new Map<string, number>();
  for (let i = 0; i < recent.length; i++) {
    const key = modelKey(recent[i]!);
    if (!rank.has(key)) rank.set(key, i);
  }
  return [...models].sort((a, b) => {
    const ra = rank.get(modelKey(a));
    const rb = rank.get(modelKey(b));
    if (ra === undefined && rb === undefined) return 0;
    if (ra === undefined) return 1;
    if (rb === undefined) return -1;
    return ra - rb;
  });
}

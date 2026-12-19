```ts
class CompactionUsageSource extends ModelUsageSource {
  readonly strategy?: string; // compaction strategy name (e.g. "pi", "codex", "kimi", "dsh")
}

class CompactionSliceTable<T> {
  constructor(namespace: string, schema: z.ZodType<T>); // binds to optional SqliteService in the current DI constructor and shares cache/init per SqliteService
  get(batchId: string): Promise<T | undefined>; // reads a cached or persisted slice by batch node id
  set(batchId: string, slice: T): void; // caches and persists a slice for a batch node id
}
```

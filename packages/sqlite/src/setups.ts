import { defineSetup, inject } from "@harness/di";
import { onScopeDispose } from "reactivity";
import { SqliteService } from "./sqliteService.ts";

export interface SqliteAutoFlushOptions {
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
}

const DEFAULT_DEBOUNCE_MS = 2_000;
const DEFAULT_MAX_WAIT_MS = 15_000;

export const useSqliteAutoFlush = defineSetup((options: SqliteAutoFlushOptions = {}) => {
  const sqlite = inject(SqliteService);
  if (!sqlite.isPersistent) return;

  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let maxWaitTimer: ReturnType<typeof setTimeout> | undefined;
  let flushing = false;
  let disposed = false;

  const clearTimers = () => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    if (maxWaitTimer !== undefined) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = undefined;
    }
  };

  const triggerFlush = () => {
    clearTimers();
    if (flushing || disposed) return;
    flushing = true;
    void sqlite
      .flush()
      .catch((error) => {
        console.error("Failed to auto-flush SQLite:", error);
      })
      .finally(() => {
        flushing = false;
      });
  };

  sqlite.hooks.dirty.use((_, next) => {
    if (!disposed) {
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(triggerFlush, debounceMs);
      debounceTimer.unref();

      if (maxWaitTimer === undefined) {
        maxWaitTimer = setTimeout(triggerFlush, maxWaitMs);
        maxWaitTimer.unref();
      }
    }
    next();
  });

  sqlite.hooks.flush.use((_, next) => {
    clearTimers();
    next();
  });

  onScopeDispose(() => {
    disposed = true;
    clearTimers();
  });
});

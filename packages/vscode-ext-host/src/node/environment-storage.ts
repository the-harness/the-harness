import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { z } from "zod";
import {
  applyEnvironmentEdit,
  environmentUpdates,
  restoreEnvironment,
  type EnvironmentEntry,
} from "../environment-edits.ts";
import type { ExtensionHostService } from "../service.ts";
import { extensionEnvironmentsTable } from "./schema.ts";

export function registerEnvironmentStorage(host: ExtensionHostService): void {
  const sqlite = inject(SqliteService);
  const entries = new Map<string, string>();
  let ready: Promise<void> | undefined;
  const ensureReady = (): Promise<void> =>
    (ready ??= (async () => {
      await sqlite.ensureTable(extensionEnvironmentsTable);
      for (const row of await sqlite.read<{ storage_file: string; entries: string }>(
        "SELECT storage_file, entries FROM extension_environments",
      )) {
        entries.set(row.storage_file, row.entries);
      }
    })());
  onServiceInit(() => ensureReady());
  host.registerMainThreadRouter(async (_session, method, args) => {
    await ensureReady();
    if (method === "environment.load") {
      return { handled: true, value: entries.get(z.string().parse(args[0])) };
    }
    if (method !== "environment.save") return { handled: false };
    const updates = environmentUpdates.parse(args[0]);
    const snapshots = new Map<string, string>();
    const changed = new Map<string, Map<string, EnvironmentEntry>>();
    for (const { file, legacy, edit } of updates) {
      let values = changed.get(file);
      if (!values) {
        values = restoreEnvironment(entries.get(file) ?? legacy ?? "[]");
        changed.set(file, values);
      }
      applyEnvironmentEdit(values, edit);
    }
    for (const [file, values] of changed) {
      const raw = JSON.stringify([...values.values()]);
      snapshots.set(file, raw);
      sqlite.write(
        "INSERT OR REPLACE INTO extension_environments (storage_file, entries) VALUES (?, ?)",
        file,
        raw,
      );
    }
    for (const [file, raw] of snapshots) entries.set(file, raw);
    return { handled: true };
  });
}

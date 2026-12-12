import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { defaultDeserialize, SyncedArrayHost } from "@harness/state-sync";
import type { ShallowReactive } from "reactivity";
import { WorkspaceSchema, type Workspace, type WorkspaceId } from "./types.ts";

export * from "./types.ts";

export class WorkspaceCatalog {
  readonly host: SyncedArrayHost<Workspace>;

  get items(): ShallowReactive<readonly Workspace[]> {
    return this.host.items as ShallowReactive<readonly Workspace[]>;
  }

  resolve(id: WorkspaceId | undefined): Workspace | undefined {
    return this.items.find((item) => item.id === id) ?? this.items[0];
  }

  constructor() {
    const sqlite = inject(SqliteService);

    const persist = (items: readonly Workspace[]) => {
      sqlite.write("DELETE FROM workspaces");
      sqlite.write("DELETE FROM workspace_agent_defaults");
      for (const [index, item] of items.entries()) {
        sqlite.write(
          "INSERT INTO workspaces (position, id, name, folders, instructions) VALUES (?, ?, ?, ?, ?)",
          index,
          item.id,
          item.name,
          JSON.stringify(item.folders),
          item.instructions,
        );
        if (item.defaultPresetId !== undefined) {
          sqlite.write(
            "INSERT INTO workspace_agent_defaults (workspace_id, preset_id) VALUES (?, ?)",
            item.id,
            item.defaultPresetId,
          );
        }
      }
    };

    this.host = new SyncedArrayHost<Workspace>([], {
      deserialize: (raw) => WorkspaceSchema.parse(defaultDeserialize(raw)),
    });

    onServiceInit(async () => {
      await sqlite.createTable(
        "workspaces",
        `
      position INTEGER NOT NULL,
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      folders TEXT NOT NULL,
      instructions TEXT NOT NULL
    `,
      );

      await sqlite.createTable(
        "workspace_agent_defaults",
        "workspace_id TEXT PRIMARY KEY, preset_id TEXT NOT NULL",
      );

      const rows = await sqlite.read<{
        id: string;
        name: string;
        folders: string;
        instructions: string;
        default_preset_id: string | null;
      }>(`
      SELECT w.id, w.name, w.folders, w.instructions, d.preset_id AS default_preset_id
      FROM workspaces w LEFT JOIN workspace_agent_defaults d ON d.workspace_id = w.id
      ORDER BY w.position ASC
    `);

      const initial: Workspace[] = rows.map((row) => ({
        id: row.id,
        name: row.name,
        folders: JSON.parse(row.folders) as string[],
        instructions: row.instructions,
        defaultPresetId: row.default_preset_id ?? undefined,
      }));
      this.host.items.push(...initial);
      this.host.subscribe(({ ops }) => {
        if (ops.length > 0) persist(this.host.items);
      });
    });
  }
}

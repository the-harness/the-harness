import { inject, onServiceInit, optionalInject } from "@harness/di";
import { HarnessIdentityService } from "@harness/harness-identity";
import { SqliteService } from "@harness/sqlite";
import { defaultDeserialize, SyncedArrayHost } from "@harness/state-sync";
import { deserializeValue, serializeValue } from "@harness/variants";
import type { ShallowReactive } from "reactivity";
import { workspaceAgentDefaultsTable, workspacesTable } from "./schema.ts";
import {
  createWorkspaceSchema,
  WorkspaceSchema,
  type Workspace,
  type WorkspaceId,
} from "./types.ts";

export * from "./types.ts";

export class WorkspaceCatalog {
  readonly host: SyncedArrayHost<Workspace>;

  get items(): ShallowReactive<readonly Workspace[]> {
    return this.host.items as ShallowReactive<readonly Workspace[]>;
  }

  resolve(id: WorkspaceId | undefined): Workspace | undefined {
    return this.items.find((item) => item.id === id) ?? this.items[0];
  }

  resolveBinding(id: WorkspaceId | undefined): Workspace | undefined {
    return id === undefined ? this.items[0] : this.items.find((item) => item.id === id);
  }

  constructor() {
    const sqlite = inject(SqliteService);
    const identity = optionalInject(HarnessIdentityService);

    const persist = (items: readonly Workspace[]) => {
      sqlite.write("DELETE FROM workspaces");
      sqlite.write("DELETE FROM workspace_agent_defaults");
      for (const [index, item] of items.entries()) {
        sqlite.write(
          "INSERT INTO workspaces (position, id, name, executors) VALUES (?, ?, ?, ?)",
          index,
          item.id,
          item.name,
          JSON.stringify(serializeValue(item.executors)),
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
      deserialize: (raw) => {
        const schema = identity ? createWorkspaceSchema(identity.id) : WorkspaceSchema;
        return schema.parse(defaultDeserialize(raw));
      },
    });

    onServiceInit(async () => {
      await sqlite.ensureTable(workspacesTable);
      await sqlite.ensureTable(workspaceAgentDefaultsTable);

      const rows = await sqlite.read<{
        id: string;
        name: string;
        executors: string;
        default_preset_id: string | null;
      }>(`
      SELECT w.id, w.name, w.executors, d.preset_id AS default_preset_id
      FROM workspaces w LEFT JOIN workspace_agent_defaults d ON d.workspace_id = w.id
      ORDER BY w.position ASC
    `);

      const schema = identity ? createWorkspaceSchema(identity.id) : WorkspaceSchema;
      const initial: Workspace[] = rows.map((row) =>
        schema.parse({
          id: row.id,
          name: row.name,
          executors: deserializeValue(JSON.parse(row.executors)),
          defaultPresetId: row.default_preset_id ?? undefined,
        }),
      );
      this.host.items.push(...initial);
      this.host.subscribe(({ ops }) => {
        if (ops.length > 0) persist(this.host.items);
      });
    });
  }
}

import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { computed, shallowRef, type ComputedRef } from "reactivity";
import { workspaceInstructionsTable } from "./schema.ts";

export class SessionInstructionsService {
  private readonly sqlite = inject(SqliteService);
  private readonly records = shallowRef<Readonly<Record<string, string>>>({});
  readonly instructions: ComputedRef<Readonly<Record<string, string>>> = computed(() => this.records.value);

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.ensureTable(workspaceInstructionsTable);
      const rows = await this.sqlite.read<{ workspace_id: string; instructions: string }>(
        "SELECT workspace_id, instructions FROM workspace_instructions",
      );
      this.records.value = Object.fromEntries(rows.map((row) => [row.workspace_id, row.instructions]));
    });
  }

  get(workspaceId: WorkspaceId): string {
    return this.records.value[workspaceId] ?? "";
  }

  set(workspaceId: WorkspaceId, instructions: string): void {
    if (this.get(workspaceId) === instructions) return;
    const { [workspaceId]: _, ...rest } = this.records.value;
    if (instructions) {
      this.sqlite.write(
        "INSERT INTO workspace_instructions (workspace_id, instructions) VALUES (?, ?) ON CONFLICT(workspace_id) DO UPDATE SET instructions = excluded.instructions",
        workspaceId,
        instructions,
      );
      this.records.value = { ...rest, [workspaceId]: instructions };
    } else {
      this.sqlite.write("DELETE FROM workspace_instructions WHERE workspace_id = ?", workspaceId);
      this.records.value = rest;
    }
  }
}

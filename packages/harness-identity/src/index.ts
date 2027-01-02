import { randomUUID } from "node:crypto";
import { brand } from "@harness/brand";
import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { harnessIdentityTable } from "./schema.ts";
import type { HarnessId } from "./types.ts";

export { HarnessIdentityRpcContract } from "./contract.ts";
export type { HarnessId } from "./types.ts";

export class HarnessIdentityService {
  private readonly database = inject(SqliteService);
  private value: HarnessId | undefined;

  constructor(initialId?: HarnessId) {
    onServiceInit(async () => {
      await this.database.ensureTable(harnessIdentityTable);
      this.database.write(
        "INSERT OR IGNORE INTO harness_identity (id, harness_id) VALUES (1, ?)",
        initialId ?? `h_${randomUUID()}`,
      );
      const [row] = await this.database.read<{ readonly harness_id: string }>(
        "SELECT harness_id FROM harness_identity WHERE id = 1",
      );
      if (!row?.harness_id) {
        throw new Error("Failed to initialize harness identity");
      }
      this.value = brand<HarnessId>(row.harness_id);
    });
  }

  get id(): HarnessId {
    if (!this.value) {
      throw new Error("HarnessIdentityService is not initialized");
    }
    return this.value;
  }
}

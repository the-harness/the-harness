import { defineTable } from "@harness/sqlite";

export const compactionSlicesTable = defineTable(`
CREATE TABLE compaction_slices (
  node_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (node_id, namespace)
);
`);

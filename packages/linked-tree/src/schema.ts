import { defineTable } from "@harness/sqlite";

export const treeNodesTable = defineTable(`
CREATE TABLE tree_nodes (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  idx INTEGER NOT NULL,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`);

export const treeBranchesTable = defineTable(`
CREATE TABLE tree_branches (
  id TEXT PRIMARY KEY,
  head_node_id TEXT,
  state TEXT NOT NULL
);
`);

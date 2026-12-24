import { defineTable } from "@harness/sqlite";

export const workspaceInstructionsTable = defineTable(`
CREATE TABLE workspace_instructions (
  workspace_id TEXT PRIMARY KEY,
  instructions TEXT NOT NULL
);
`);

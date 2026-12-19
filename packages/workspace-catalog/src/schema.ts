import { defineTable } from "@harness/sqlite";

export const workspacesTable = defineTable(`
CREATE TABLE workspaces (
  position INTEGER NOT NULL,
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  executors TEXT NOT NULL
);
`);

export const workspaceAgentDefaultsTable = defineTable(`
CREATE TABLE workspace_agent_defaults (
  workspace_id TEXT PRIMARY KEY,
  preset_id TEXT NOT NULL
);
`);

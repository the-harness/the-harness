import { defineTable } from "@harness/sqlite";

export const sessionDraftsTable = defineTable(`
CREATE TABLE session_drafts (
  session_id TEXT PRIMARY KEY,
  workspace_id TEXT
);
CREATE INDEX idx_session_drafts_ws ON session_drafts (workspace_id);
`);

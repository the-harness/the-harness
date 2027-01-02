import { defineTable } from "@harness/sqlite";

export const sessionListEntriesTable = defineTable(`
CREATE TABLE session_list_entries (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  parent_id TEXT,
  sort_at INTEGER NOT NULL
);
CREATE INDEX idx_session_list_top_ws
  ON session_list_entries (workspace_id, sort_at DESC, id DESC)
  WHERE parent_id IS NULL;
CREATE INDEX idx_session_list_children
  ON session_list_entries (parent_id, sort_at DESC, id DESC)
  WHERE parent_id IS NOT NULL;
`);

import { defineTable } from "@harness/sqlite";

export const decisionItemsTable = defineTable(`
CREATE TABLE decision_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  evidence_json TEXT,
  options_json TEXT NOT NULL,
  reply_to_session_id TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolution_json TEXT
);
CREATE INDEX idx_decision_items_status_created ON decision_items (status, created_at DESC);
`);

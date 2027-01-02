import { defineTable } from "@harness/sqlite";

export const sessionPinsTable = defineTable(`
CREATE TABLE session_pins (
  session_id TEXT PRIMARY KEY,
  pinned_at INTEGER NOT NULL
);
CREATE INDEX idx_session_pins_at ON session_pins (pinned_at DESC, session_id DESC);
`);

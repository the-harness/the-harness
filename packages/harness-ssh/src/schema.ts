import { defineTable } from "@harness/sqlite";

export const sshHarnessesTable = defineTable(`
CREATE TABLE ssh_harnesses (
  config_id TEXT PRIMARY KEY,
  harness_id TEXT UNIQUE,
  config TEXT NOT NULL
);
`);

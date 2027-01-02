import { defineTable } from "@harness/sqlite";

export const browserHstsTable = defineTable(`
CREATE TABLE browser_hsts (
  host TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  include_subdomains INTEGER NOT NULL
);
`);

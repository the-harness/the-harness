import { defineTable } from "@harness/sqlite";

export const browserCookiesTable = defineTable(`
CREATE TABLE browser_cookies (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  value_enc TEXT NOT NULL,
  domain TEXT NOT NULL,
  host_only INTEGER NOT NULL,
  path TEXT NOT NULL,
  expires_at INTEGER,
  secure INTEGER NOT NULL,
  http_only INTEGER NOT NULL,
  same_site TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_browser_cookies_domain ON browser_cookies (domain);
`);

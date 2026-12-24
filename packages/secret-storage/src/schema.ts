import { defineTable } from "@harness/sqlite";

export const extensionSecretsTable = defineTable(`
CREATE TABLE extension_secrets (
  profile_id TEXT NOT NULL,
  extension_id TEXT NOT NULL,
  key TEXT NOT NULL,
  nonce BLOB NOT NULL,
  tag BLOB NOT NULL,
  ciphertext BLOB NOT NULL,
  PRIMARY KEY (profile_id, extension_id, key)
);
`);

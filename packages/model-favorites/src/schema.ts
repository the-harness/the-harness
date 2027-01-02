import { defineTable } from "@harness/sqlite";

export const modelFavoritesTable = defineTable(`
CREATE TABLE model_favorites (
  provider TEXT NOT NULL,
  id TEXT NOT NULL,
  PRIMARY KEY (provider, id)
);
`);

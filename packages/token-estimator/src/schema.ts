import { defineTable } from "@harness/sqlite";

export const tokenEstimatorModelsTable = defineTable(`
CREATE TABLE token_estimator_models (
  model_id TEXT PRIMARY KEY,
  state TEXT NOT NULL
);
`);

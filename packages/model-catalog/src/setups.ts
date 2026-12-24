import { defineSetup } from "@harness/di";
import type { ModelCatalogService } from "./index.ts";
import { startModelCatalogRefresh } from "./refresh.ts";
import type { ModelCatalogRefreshOptions } from "./types.ts";

export const useModelCatalogRefresh = defineSetup(
  (catalog: ModelCatalogService, options: ModelCatalogRefreshOptions = {}) => {
    startModelCatalogRefresh(catalog, options);
  },
);

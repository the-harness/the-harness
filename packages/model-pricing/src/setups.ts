import { defineSetup, inject } from "@harness/di";
import type { ModelCatalogRefreshOptions } from "@harness/model-catalog";
import { useModelCatalogRefresh } from "@harness/model-catalog/setups";
import { ModelsDevPricingCatalogService, modelsDevCatalogSymbol } from "./modelsDevCatalog.ts";

export const useModelsDevPricingCatalogRefresh = defineSetup(
  (options: ModelCatalogRefreshOptions = {}) => {
    useModelCatalogRefresh(inject(ModelsDevPricingCatalogService)[modelsDevCatalogSymbol], options);
  },
);

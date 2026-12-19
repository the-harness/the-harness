import { defineSetup, inject } from "@harness/di";
import { UiProviderManagerService } from "@harness/provider-manager/ui";
import { RpcClientService } from "@harness/rpc";
import { DeepSeekCatalogContract, DiscoverDeepSeekModelsSchema } from "./contract.ts";

export const useDeepSeekProviderEditor = defineSetup(() => {
  const catalogRpc = inject(RpcClientService).use(DeepSeekCatalogContract);
  inject(UiProviderManagerService).use("deepseek", {
    baseUrlPlaceholder: "https://api.deepseek.com",
    defaultConfig: { autoDiscover: true },
    discover: async ({ baseUrl, apiKey, signal }) => {
      const parsed = DiscoverDeepSeekModelsSchema.parse({
        baseUrl: baseUrl || undefined,
        apiKey,
      });
      return catalogRpc.discover(parsed, signal);
    },
  });
});

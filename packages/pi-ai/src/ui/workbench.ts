import { defineSetup, inject } from "@harness/di";
import { UiProviderManagerService } from "@harness/provider-manager/ui";
import { RpcClientService } from "@harness/rpc";
import {
  DiscoverModelsSchema,
  PiAiCatalogContract,
  providerProtocols,
  type ProviderProtocol,
} from "../contract.ts";
import PiAiAdvancedEditor from "./PiAiAdvancedEditor.vue";

export const usePiAiProviderEditor = defineSetup(() => {
  const manager = inject(UiProviderManagerService);
  const catalogRpc = inject(RpcClientService).use(PiAiCatalogContract);
  for (const protocol of Object.keys(providerProtocols) as ProviderProtocol[]) {
    manager.use(protocol, {
      baseUrlRequired: true,
      baseUrlPlaceholder: "https://api.example.com/v1",
      defaultConfig: { autoDiscover: true, protocol },
      advanced: PiAiAdvancedEditor,
      discover: async ({ baseUrl, apiKey, config, signal }) => {
        const parsed = DiscoverModelsSchema.parse({
          protocol,
          baseUrl,
          catalogUrl:
            typeof config.catalogUrl === "string" && config.catalogUrl.trim()
              ? config.catalogUrl.trim()
              : undefined,
          apiKey,
        });
        return catalogRpc.discover(parsed, signal);
      },
    });
  }
});

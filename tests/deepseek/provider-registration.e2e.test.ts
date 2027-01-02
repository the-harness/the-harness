import { describe, expect, it } from "vite-plus/test";
import * as deepseekMod from "../../packages/deepseek/src/index.ts";
import * as deepseekSetupsMod from "../../packages/deepseek/src/setups.ts";
import * as di from "../../packages/di/src/index.ts";
import * as modelCatalogMod from "../../packages/model-catalog/src/index.ts";
import * as modelProviderMod from "../../packages/model-provider/src/index.ts";
import * as providerManagerMod from "../../packages/provider-manager/src/index.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";
describe("deepseek provider registration", () => {
  it("exposes configured models and keeps default models when /models has no default overlap", async () => {

    const root = di.Scope.createRoot();
    root.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      modelProviderMod.ModelProviderManager,
      providerManagerMod.ProviderManagerService,
    ]);
    root.setup(() => {
      deepseekSetupsMod.useDeepSeekModelProviderDefinition();
    });
    await root.ready();

    try {
      const providerManager = root.get(providerManagerMod.ProviderManagerService);
      const modelProviders = root.get(modelProviderMod.ModelProviderManager);

      const savedCustom = providerManager.save({
        type: "deepseek",
        name: "DeepSeek Custom",
        config: {
          apiKey: "test-key",
          baseUrl: "http://127.0.0.1:1/v1",
          models: [
            {
              id: "deepseek-custom-test",
              name: "DeepSeek Custom Test",
              contextWindow: 131_072,
              maxTokens: 8_192,
              reasoning: true,
              efforts: ["low", "high"],
              defaultEffort: "high",
              vision: true,
              supportsToolCalls: true,
            },
          ],
        },
      });
      expect(
        modelProviders.models.filter((m) => m.provider === savedCustom.id).map((m) => m.id),
      ).toEqual([`${savedCustom.id}/deepseek-custom-test`]);

      const mockFetch = async () =>
        new Response(JSON.stringify({ data: [{ id: "deepseek-chat" }, { id: "mock-model" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      const nonDefaultScope = deepseekMod.createDeepSeekProviderScope(modelProviders, {
        id: "deepseek-non-default",
        apiKey: "test-key",
        baseUrl: "http://mock.local/v1",
        catalogRefreshIntervalMs: false,
        fetch: mockFetch as typeof fetch,
      });
      try {
        await nonDefaultScope.get(modelCatalogMod.ModelCatalogService).refresh();
        expect(
          modelProviders.models.filter((m) => m.provider === "deepseek-non-default").length,
        ).toBeGreaterThan(0);
      } finally {
        nonDefaultScope.dispose();
      }
    } finally {
      root.dispose();
    }
});
});

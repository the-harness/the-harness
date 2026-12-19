import { describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

describe("deepseek provider registration", () => {
  it("exposes configured models and keeps default models when /models has no default overlap", async () => {
    const modules = await createHarnessModules();
    try {
      const [
        deepseekMod,
        deepseekSetupsMod,
        di,
        modelCatalogMod,
        modelProviderMod,
        providerManagerMod,
        sqliteMod,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/deepseek/src/index.ts")>(
          "/packages/deepseek/src/index.ts",
        ),
        modules.load<typeof import("../../packages/deepseek/src/setups.ts")>(
          "/packages/deepseek/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/model-catalog/src/index.ts")>(
          "/packages/model-catalog/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/provider-manager/src/index.ts")>(
          "/packages/provider-manager/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
      ]);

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
    } finally {
      await modules.close();
    }
  });
});

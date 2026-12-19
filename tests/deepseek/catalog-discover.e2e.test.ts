import { describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

describe("deepseek catalog discovery", () => {
  it("fetches /models via deepseekCatalog.discover and maps discovered entries to ConfiguredModel[]", async () => {
    const modules = await createHarnessModules();
    try {
      const [
        deepseekCoreMod,
        deepseekContractMod,
        deepseekSetupsMod,
        di,
        modelProviderMod,
        providerManagerMod,
        rpcMod,
        sqliteMod,
        transportMod,
        transportDirectMod,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/deepseek-core/src/index.ts")>(
          "/packages/deepseek-core/src/index.ts",
        ),
        modules.load<typeof import("../../packages/deepseek/src/contract.ts")>(
          "/packages/deepseek/src/contract.ts",
        ),
        modules.load<typeof import("../../packages/deepseek/src/setups.ts")>(
          "/packages/deepseek/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/provider-manager/src/index.ts")>(
          "/packages/provider-manager/src/index.ts",
        ),
        modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport/src/index.ts")>(
          "/packages/transport/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport-direct/src/index.ts")>(
          "/packages/transport-direct/src/index.ts",
        ),
      ]);

      const requests: Array<{ url: string; authorization: string | null }> = [];
      const catalogEntries = [
        {
          id: "deepseek-flash",
          name: "DeepSeek-V4.1-Flash",
          context_window: 1_048_576,
          max_tokens: 256_000,
          reasoning: ["off", "low", "high", "max"],
          default_reasoning: "high",
          input_modalities: ["text", "image"],
          supports_tool_calls: true,
          system_prompt_update: "in-history",
          tool_update: "addition-only",
        },
        {
          id: "deepseek-custom-r1",
          name: "DeepSeek Custom R1",
          context_window: 262_144,
          max_tokens: 32_768,
          reasoning: ["low", "high"],
          default_reasoning: "low",
          input_modalities: ["text"],
          supports_tool_calls: false,
          system_prompt_update: "leading-only",
          tool_update: "in-history",
        },
      ];

      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        requests.push({ url, authorization: headers.get("authorization") });
        return new Response(JSON.stringify({ data: catalogEntries }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });

      const serverScope = di.Scope.createRoot();
      serverScope.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
        [transportMod.ServerTransport, transportMod.RootServerTransport],
        rpcMod.RpcServerService,
        modelProviderMod.ModelProviderManager,
        providerManagerMod.ProviderManagerService,
      ]);
      serverScope.setup(() => {
        deepseekSetupsMod.useDeepSeekModelProviderDefinition();
      });
      await serverScope.ready();

      const serverTransport = serverScope.get(transportMod.ServerTransport);
      const clientScope = di.Scope.createRoot();
      clientScope.provideAll([
        [
          transportMod.TransportClient,
          di.createDescriptor(transportDirectMod.DirectTransportClient, serverTransport),
        ],
        rpcMod.RpcClientService,
      ]);
      await clientScope.ready();

      try {
        const catalogClient = clientScope.run(() =>
          clientScope.get(rpcMod.RpcClientService).use(deepseekContractMod.DeepSeekCatalogContract),
        )!;

        const customModels = await catalogClient.discover({
          baseUrl: "https://custom.deepseek.example/v1/",
          apiKey: "sk-test-secret",
        });

        expect(requests[0]).toEqual({
          url: "https://custom.deepseek.example/v1/models",
          authorization: "Bearer sk-test-secret",
        });

        const expectedConfigs = deepseekCoreMod.toDeepSeekModelConfigs(
          catalogEntries,
          catalogEntries.map((entry) => entry.id),
        );
        expect(customModels).toEqual(
          expectedConfigs.map((model) => ({
            id: model.id,
            name: model.name ?? "",
            contextWindow: Math.max(1, model.contextWindow ?? 131_072),
            maxTokens: Math.min(
              Math.max(1, model.contextWindow ?? 131_072),
              Math.max(1, model.maxTokens ?? 8_192),
            ),
            reasoning: Boolean(model.reasoning),
            efforts: Array.isArray(model.reasoning) ? model.reasoning : undefined,
            defaultEffort:
              typeof model.defaultReasoning === "string" ? model.defaultReasoning : undefined,
            vision: Boolean(model.inputModalities?.some((modality) => modality.type === "image")),
            supportsToolCalls: model.supportsToolCalls ?? true,
            systemPromptUpdate: model.systemPromptUpdate,
            toolUpdate: model.toolUpdate,
          })),
        );

        const defaultModels = await catalogClient.discover({});
        expect(requests[1]).toEqual({
          url: `${deepseekCoreMod.DEEPSEEK_DEFAULT_BASE_URL}/models`,
          authorization: null,
        });
        expect(defaultModels).toEqual(customModels);
      } finally {
        vi.unstubAllGlobals();
        clientScope.dispose();
        serverScope.dispose();
      }
    } finally {
      await modules.close();
    }
  });
});

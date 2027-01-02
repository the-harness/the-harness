import { expect, it } from "vite-plus/test";
import * as auth from "../../packages/auth/src/index.ts";
import * as deepseek from "../../packages/deepseek/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as catalogApi from "../../packages/model-catalog/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as selection from "../../packages/model-selection/src/index.ts";
import * as modelApi from "../../packages/model/src/index.ts";
import * as openai from "../../packages/openai-model-catalog/src/index.ts";

it("keeps the latest catalog through a recording provider when refreshes complete out of order", async () => {
  const root = di.Scope.createRoot();
    try {
      root.provideAll([providers.ModelProviderManager]);
      const pending: ((response: Response) => void)[] = [];
      const urls: string[] = [];
      const scope = root.get(providers.ModelProviderManager).createProviderScope("gateway");
      scope.provideAll([
        auth.NoAuthService,
        di.createDescriptor(openai.OpenAIModelCatalogService, {
          url: "https://fixture.invalid/tenant/anthropic/v1/models?region=test&client=fixture",
          fetch: async (input, init) => {
            urls.push(String(input));
            init?.signal?.throwIfAborted();
            return new Promise<Response>((resolve) => pending.push(resolve));
          },
        }),
      ]);
      const catalog = scope.get(catalogApi.ModelCatalogService);
      const modalities = {
        inputModalities: [modelApi.TextModality.create()], outputModalities: [modelApi.TextModality.create()],
      };
      const configured = [
        { ...modalities, id: "deepseek-newest", contextWindow: 128_000, maxTokens: 400 },
        { ...modalities, id: "explicit-alias", name: "Local name", reasoning: ["low", "max"], maxTokens: 400, defaultReasoning: "max" },
      ];
      scope.provide(di.createDescriptor(mock.RecordingLlmProvider,
        di.createDescriptor(deepseek.DeepSeekLlmProvider, {
          models: () => deepseek.mergeDeepSeekModels(
            deepseek.toDeepSeekModelConfigs(catalog.models ?? [], configured.map((model) => model.id)), configured,
          ),
        }),
      ));
      const provider = scope.get(providers.ModelProvider);
      const first = catalog.refresh();
      const second = catalog.refresh();
      await expect.poll(() => pending.length).toBe(2);
      await expect(catalog.refresh(AbortSignal.abort(new Error("already canceled"))))
        .rejects.toThrow("already canceled");
      expect(urls).toEqual(Array(2).fill("https://fixture.invalid/tenant/anthropic/v1/models?region=test&client=fixture"));
      pending[1]!(Response.json({ data: [
        { id: "deepseek-newest", thinking: { supported_types: ["enabled"] }, effort: { supported_levels: ["medium", "xhigh"], default_level: "xhigh" } },
        { id: "explicit-alias", name: "Remote name", max_output_tokens: 800, context_window: 100_000, effort: { default_level: "low" } },
      ] }));
      await second;
      pending[0]!(Response.json({ data: [{ id: "deepseek-outdated" }] }));
      await first;
      expect(catalog.models).toMatchObject([
        { id: "deepseek-newest", effort: { supported_levels: ["medium", "xhigh"], default_level: "xhigh" } },
        { id: "explicit-alias" },
      ]);
      const currentModels = root.get(providers.ModelProviderManager).models;
      expect(currentModels).toMatchObject([
        { id: "gateway/deepseek-newest" },
        { id: "gateway/explicit-alias", name: "Local name" },
      ]);
      expect(currentModels[1]?.get(modelApi.ModelMaxTokensField)).toBe(400);
      expect(currentModels[1]?.get(modelApi.ModelContextWindowField)).toBe(100_000);
      expect(currentModels[0]?.get(selection.ReasoningCapabilityField)).toEqual({
        supported: ["medium", "xhigh"],
        default: "xhigh",
      });
      expect(currentModels[1]?.get(selection.ReasoningCapabilityField)?.default).toBe("max");

      const controller = new AbortController();
      const aborted = catalog.refresh(controller.signal);
      const rejected = expect(aborted).rejects.toThrow("cancel refresh");
      await expect.poll(() => pending.length).toBe(3);
      controller.abort(new Error("cancel refresh"));
      pending[2]!(Response.json({ data: [] }));
      await rejected;
      expect(catalog.models).toHaveLength(2);
      expect(provider.models.map((model) => model.id)).toEqual(["gateway/deepseek-newest", "gateway/explicit-alias"]);
    } finally {
      root.dispose();
    }
});

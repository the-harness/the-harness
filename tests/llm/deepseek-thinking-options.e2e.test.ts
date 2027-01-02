import { expect, it } from "vite-plus/test";
import * as deepseek from "../../packages/deepseek/src/index.ts";
import * as deepseekSetups from "../../packages/deepseek/src/setups.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as catalogApi from "../../packages/model-catalog/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as selection from "../../packages/model-selection/src/index.ts";
import * as modelApi from "../../packages/model/src/index.ts";

it.each([undefined, "max", "off"] as const)(
  "DeepSeek exposes Off and reports the effective default with configuration %s",
  async (defaultReasoningEffort) => {
    const root = di.Scope.createRoot();
      try {
        root.provideAll([providers.ModelProviderManager]);
        const requests: Record<string, unknown>[] = [];
        const metadata = {
          inputModalities: [modelApi.TextModality.create()], outputModalities: [modelApi.TextModality.create()],
          contextWindow: 128_000, maxTokens: 100,
        };
        root.setup(() => deepseekSetups.useDeepSeekProvider({
          baseUrl: "https://fixture.invalid",
          apiKey: "",
          defaultReasoningEffort,
          models: [
            ...deepseek.DEEPSEEK_DEFAULT_MODELS,
            { ...metadata, id: "deepseek-discovered-flash" },
            { ...metadata, id: "explicit-thinking", reasoning: true, defaultReasoning: "max" },
          ],
          fetch: async (input, init) => {
            const request = new Request(input, init);
            if (new URL(request.url).pathname === "/models") {
              return Response.json({ data: [
                { id: "deepseek-flash" },
                { id: "deepseek-v4-pro" },
                {
                id: "deepseek-discovered-flash",
                effort: { supported_levels: ["low", "high", "max"] },
                api_capabilities: { anthropic_messages: {} },
              }] });
            }
            requests.push(await request.json() as Record<string, unknown>);
            return new Response('data: {"type":"message_stop"}\n\n');
          },
        }));
        const scope = root.get(providers.ModelProviderManager).providers.get("deepseek")!;
        const catalog = scope.get(catalogApi.ModelCatalogService);
        await catalog.refresh();
        const service = root.get(providers.ModelProviderManager);
        for (const [id, expectedReasoning, expectedDefault] of [
          ["deepseek/deepseek-flash", ["off", "low", "high", "max"], defaultReasoningEffort ?? "high"],
          ["deepseek/deepseek-v4-pro", ["off", "low", "high", "max"], defaultReasoningEffort ?? "high"],
          ["deepseek/deepseek-discovered-flash", ["low", "high", "max"], defaultReasoningEffort],
          ["deepseek/explicit-thinking", true, defaultReasoningEffort ?? "max"],
        ] as const) {
          const model = service.models.find((item) => item.id === id)!;
          const cap = model.get(selection.ReasoningCapabilityField);
          expect(cap?.supported).toEqual(expectedReasoning);
          expect(cap?.default).toBe(expectedReasoning === true ? expectedDefault !== "off" : expectedDefault);
          for (const reasoning of [undefined, "off"] as const) {
            const options =
              reasoning !== undefined
                ? new modelApi.ModelOptions().set(selection.ReasoningField, reasoning)
                : undefined;
            const stream = service.getModelScope(model.id)!.get(modelApi.ModelService).stream({
              options,
              messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hello" })] })],
              usageSource: modelApi.UnknownModelUsageSource.create({}),
            });
            await Array.fromAsync(stream);
            await stream.result();
            const expected = reasoning ?? expectedDefault;
            expect(requests.at(-1)?.thinking).toEqual(expected === undefined ? undefined : { type: expected === "off" ? "disabled" : "enabled" });
            expect(requests.at(-1)?.output_config).toEqual(expected === undefined || expected === "off" ? undefined : { effort: expected });
          }
        }
      } finally {
        root.dispose();
      }
  },
);

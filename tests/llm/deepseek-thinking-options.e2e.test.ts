import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it.each([undefined, "max", "off"] as const)(
  "DeepSeek exposes Off and reports the effective default with configuration %s",
  async (defaultReasoningEffort) => {
    const modules = await createHarnessModules();
    try {
      const [catalogApi, deepseek, di, llm, providers] = await Promise.all([
        modules.load<typeof import("../../packages/model-catalog/src/index.ts")>("/packages/model-catalog/src/index.ts"),
        modules.load<typeof import("../../packages/deepseek/src/index.ts")>("/packages/deepseek/src/index.ts"),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      ]);
      const root = di.createRootScope();
      try {
        root.provideAll([providers.ModelProviderManager, llm.LlmService]);
        const requests: Record<string, unknown>[] = [];
        const metadata = {
          inputModalities: [llm.TextModality.create()], outputModalities: [llm.TextModality.create()],
          contextWindow: 128_000, maxTokens: 100,
        };
        root.setup(() => deepseek.useDeepSeekProvider({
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
        const service = root.get(llm.LlmService);
        for (const [id, expectedReasoning, expectedDefault] of [
          ["deepseek-flash", ["off", "low", "high", "max"], defaultReasoningEffort ?? "high"],
          ["deepseek-v4-pro", ["off", "low", "high", "max"], defaultReasoningEffort ?? "high"],
          ["deepseek-discovered-flash", ["low", "high", "max"], defaultReasoningEffort],
          ["explicit-thinking", true, defaultReasoningEffort ?? "max"],
        ] as const) {
          const model = service.models.find((item) => item.id === id)!;
          expect(model.reasoning).toEqual(expectedReasoning);
          expect(model.defaultReasoning).toBe(expectedReasoning === true ? expectedDefault !== "off" : expectedDefault);
          for (const reasoning of [undefined, "off"] as const) {
            const stream = service.stream({
              provider: model.provider,
              model: model.id,
              reasoning,
              messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hello" })] })],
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
    } finally {
      await modules.close();
    }
  },
);

import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("keeps mid-conversation unsectioned SystemMessage in history when systemPromptUpdate is in-history", async () => {
  const modules = await createHarnessModules();
  try {
    const [deepseek, di, llm, modelApi, providers] = await Promise.all([
      modules.load<typeof import("../../packages/deepseek/src/index.ts")>(
        "/packages/deepseek/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
    ]);
    const root = di.Scope.createRoot();
    try {
      root.provideAll([providers.ModelProviderManager]);
      const manager = root.get(providers.ModelProviderManager);
      const requests: unknown[] = [];
      const provider = manager.createProviderScope("deepseek");
      provider.provide(
        di.createDescriptor(deepseek.DeepSeekLlmProvider, {
          baseUrl: "https://fixture.invalid",
          apiKey: "",
          models: [
            {
              id: "deepseek-in-history",
              reasoning: false,
              contextWindow: 128_000,
              maxTokens: 4_096,
              systemPromptUpdate: "in-history",
              inputModalities: [modelApi.TextModality.create()],
              outputModalities: [modelApi.TextModality.create()],
            },
            {
              id: "deepseek-leading-only",
              reasoning: false,
              contextWindow: 128_000,
              maxTokens: 4_096,
              systemPromptUpdate: "leading-only",
              inputModalities: [modelApi.TextModality.create()],
              outputModalities: [modelApi.TextModality.create()],
            },
          ],
          fetch: async (input, init) => {
            const request = new Request(input, init);
            requests.push(await request.json());
            return new Response(
              [
                'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
                'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
                'data: {"type":"content_block_stop","index":0}\n\n',
                'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
                'data: {"type":"message_stop"}\n\n',
              ].join(""),
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        }),
      );

      const blocks = (text: string) => [llm.TextBlock.create({ text })];
      const messages = [
        llm.SystemMessage.create({ content: blocks("Base") }),
        llm.SystemMessage.create({ sectionId: "workspace", content: blocks("Original") }),
        llm.UserMessage.create({ content: blocks("First question") }),
        llm.AssistantMessage.create({
          provider: "deepseek",
          model: "deepseek-in-history",
          content: blocks("First answer"),
        }),
        llm.SystemMessage.create({ content: blocks("Mid-conversation delta") }),
        llm.UserMessage.create({ content: blocks("Second question") }),
        llm.SystemMessage.create({ sectionId: "workspace", content: blocks("Updated") }),
        llm.AssistantMessage.create({
          provider: "deepseek",
          model: "deepseek-in-history",
          content: blocks("Second answer"),
        }),
        llm.UserMessage.create({ content: blocks("Third question") }),
      ];

      const inHistoryModel = manager
        .getModelScope("deepseek/deepseek-in-history")!
        .get(modelApi.ModelService);
      const stream1 = inHistoryModel.stream({
        messages,
        usageSource: modelApi.UnknownModelUsageSource.create({}),
      });
      await Array.fromAsync(stream1);
      expect((await stream1.result()).error).toBeUndefined();

      const leadingOnlyModel = manager
        .getModelScope("deepseek/deepseek-leading-only")!
        .get(modelApi.ModelService);
      const stream2 = leadingOnlyModel.stream({
        messages,
        usageSource: modelApi.UnknownModelUsageSource.create({}),
      });
      await Array.fromAsync(stream2);
      expect((await stream2.result()).error).toBeUndefined();

      const wireText = (role: string, text: string) => ({
        role,
        content: [{ type: "text", text }],
      });

      expect(requests[0]).toMatchObject({
        system: "Base\n\nOriginal",
        messages: [
          wireText("user", "First question"),
          wireText("assistant", "First answer"),
          wireText("user", "Second question"),
          wireText("system", "Base\n\nMid-conversation delta\n\nOriginal"),
          wireText("system", "Base\n\nMid-conversation delta\n\nUpdated"),
          wireText("assistant", "Second answer"),
          wireText("user", "Third question"),
        ],
      });
      expect(requests[1]).toMatchObject({
        system: "Base\n\nMid-conversation delta\n\nUpdated",
        messages: [
          wireText("user", "First question"),
          wireText("assistant", "First answer"),
          wireText("user", "Second question"),
          wireText("assistant", "Second answer"),
          wireText("user", "Third question"),
        ],
      });
    } finally {
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});

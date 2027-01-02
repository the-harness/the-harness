import { expect, it } from "vite-plus/test";
import * as deepseek from "../../packages/deepseek/src/setups.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as catalogApi from "../../packages/model-catalog/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelApi from "../../packages/model/src/index.ts";

it("keeps a DeepSeek stream's model configuration through a catalog refresh", async () => {
  const root = di.Scope.createRoot();
    try {
      root.provideAll([providers.ModelProviderManager]);
      let promptMode = "in-history";
      let maxOutputTokens = 200;
      const requests: unknown[] = [];
      root.setup(() =>
        deepseek.useDeepSeekProvider({
          baseUrl: "https://fixture.invalid",
          apiKey: "",
          models: [{
            id: "deepseek-model-fixture", reasoning: false, contextWindow: 128_000,
            inputModalities: [modelApi.TextModality.create()], outputModalities: [modelApi.TextModality.create()],
          }],
          fetch: async (input, init) => {
            const request = new Request(input, init);
            if (new URL(request.url).pathname === "/models") {
              return Response.json({
                data: [
                  {
                    id: "deepseek-model-fixture",
                    max_output_tokens: maxOutputTokens,
                    api_capabilities: { anthropic_messages: { system_prompt_update: promptMode } },
                  },
                ],
              });
            }
            requests.push(await request.json());
            return new Response('data: {"type":"message_stop"}\n\n');
          },
        }),
      );
      const scope = root.get(providers.ModelProviderManager).providers.get("deepseek")!;
      const catalog = scope.get(catalogApi.ModelCatalogService);
      const service = root.get(providers.ModelProviderManager);
      const blocks = (text: string) => [llm.TextBlock.create({ text })];
      const request = {
        model: "deepseek/deepseek-model-fixture",
        messages: [
          llm.SystemMessage.create({ content: blocks("Base") }),
          llm.SystemMessage.create({ sectionId: "workspace", content: blocks("Original") }),
          llm.UserMessage.create({ content: blocks("First question") }),
          llm.SystemMessage.create({ sectionId: "workspace", content: blocks("Updated") }),
          llm.AssistantMessage.create({
            provider: "deepseek",
            model: "deepseek-model-fixture",
            content: blocks("First answer"),
          }),
          llm.UserMessage.create({ content: blocks("Next question") }),
        ],
        usageSource: modelApi.UnknownModelUsageSource.create({}),
      };

      await catalog.refresh();
      const modelService = service.getModelScope(request.model)!.get(modelApi.ModelService);
      const opened = modelService.stream(request);
      promptMode = "leading-only";
      maxOutputTokens = 400;
      await catalog.refresh();

      await Array.fromAsync(opened);
      expect((await opened.result()).stopReason).toBe("stop");
      const current = modelService.stream(request);
      await Array.fromAsync(current);
      expect((await current.result()).stopReason).toBe("stop");

      const wireText = (role: string, text: string) => ({
        role,
        content: [{ type: "text", text }],
      });
      expect(requests[0]).toMatchObject({
        max_tokens: 200,
        system: "Base\n\nOriginal",
        messages: [
          wireText("user", "First question"),
          wireText("system", "Base\n\nUpdated"),
          wireText("assistant", "First answer"),
          wireText("user", "Next question"),
        ],
      });
      expect(requests[1]).toMatchObject({
        max_tokens: 400,
        system: "Base\n\nUpdated",
        messages: [
          wireText("user", "First question"),
          wireText("assistant", "First answer"),
          wireText("user", "Next question"),
        ],
      });
    } finally {
      root.dispose();
    }
});

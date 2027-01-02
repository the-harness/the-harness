import { afterEach, expect, it, vi } from "vite-plus/test";
import { shallowRef } from "reactivity";
import { brand } from "@harness/brand";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as toolUpdate from "../../packages/llm-tool-update/src/index.ts";
import * as modelApi from "../../packages/model/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as selection from "../../packages/model-selection/src/index.ts";
import * as piAi from "../../packages/pi-ai/src/index.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("sends output_config.effort without budget_tokens for anthropic-messages models with efforts", async () => {
  const root = di.Scope.createRoot();
  try {
    root.provideAll([providers.ModelProviderManager]);
    root.setup(() => {
      const manager = di.inject(providers.ModelProviderManager);
      const providerScope = manager.createProviderScope("custom");
      providerScope.provide(
        providers.ModelProvider,
        di.createDescriptor(
          piAi.ConfiguredLlmProvider,
          shallowRef({
            apiKey: "test-key",
            summary: {
              id: brand("custom"),
              name: "Custom",
              protocol: "anthropic-messages",
              baseUrl: "https://fixture.invalid",
              deductRelayCacheFromInput: false,
              models: [
                {
                  id: "gemini-4-neon",
                  name: "Gemini 4 Neon",
                  contextWindow: 128_000,
                  maxTokens: 16_384,
                  vision: false,
                  reasoning: true,
                  efforts: ["off", "low", "medium", "high"],
                },
                {
                  id: "legacy-claude",
                  name: "Legacy Claude",
                  contextWindow: 128_000,
                  maxTokens: 16_384,
                  vision: false,
                  reasoning: true,
                },
              ],
            },
          }),
        ),
      );
    });
    await root.ready();

    const captured: {
      thinking?: Record<string, unknown>;
      output_config?: Record<string, unknown>;
      tools?: Record<string, unknown>[];
      messages?: { role: string; content: unknown }[];
    }[] = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        thinking?: Record<string, unknown>;
        output_config?: Record<string, unknown>;
        tools?: Record<string, unknown>[];
        messages?: { role: string; content: unknown }[];
      };
      captured.push({
        thinking: body.thinking,
        output_config: body.output_config,
        tools: body.tools,
        messages: body.messages,
      });
      return new Response('data: {"type":"message_stop"}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });

    const manager = root.get(providers.ModelProviderManager);
    const request = {
      messages: [
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hi" })] }),
        toolUpdate.AddToolMessage.create({
          content: [],
          tool: llm.FunctionToolDeclaration.create({
            name: "ping",
            description: "ping",
            parameters: { type: "object", properties: {} },
          }),
        }),
      ],
      usageSource: modelApi.UnknownModelUsageSource.create({}),
    };

    const neonAssistant = llm.AssistantMessage.create({
      provider: "custom",
      model: "custom/gemini-4-neon",
      content: [
        llm.TextBlock.create({ text: "Done." }),
        llm.ThinkingBlock.create({ thinking: "", signature: "afflux-text:sig" }),
      ],
    });
    const neonService = manager.getModelScope(brand<modelApi.ModelId>("custom/gemini-4-neon"))!.get(modelApi.ModelService);
    const enabledStream = neonService.stream({
      ...request,
      messages: [
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Start" })] }),
        neonAssistant,
        ...request.messages,
      ],
    });
    await Array.fromAsync(enabledStream);
    await enabledStream.result();

    const disabledStream = neonService.stream({
      ...request,
      options: new modelApi.ModelOptions().set(selection.ReasoningField, "off"),
    });
    await Array.fromAsync(disabledStream);
    await disabledStream.result();

    const legacyService = manager.getModelScope(brand<modelApi.ModelId>("custom/legacy-claude"))!.get(modelApi.ModelService);
    const legacyStream = legacyService.stream(request);
    await Array.fromAsync(legacyStream);
    await legacyStream.result();

    expect(captured[0]?.thinking).toEqual({ type: "adaptive" });
    expect(captured[0]?.output_config).toEqual({ effort: "high" });
    expect(captured[0]?.thinking).not.toHaveProperty("budget_tokens");
    expect(captured[0]?.tools?.[0]).not.toHaveProperty("eager_input_streaming");
    expect(captured[0]?.messages?.[1]?.content).toEqual([{ type: "text", text: "Done." }]);

    expect(captured[1]?.thinking).toEqual({ type: "disabled" });
    expect(captured[1]?.output_config).toBeUndefined();

    expect(captured[2]?.thinking).toMatchObject({
      type: "enabled",
      budget_tokens: expect.any(Number),
    });
    expect(captured[2]?.output_config).toBeUndefined();
    expect(captured[2]?.tools?.[0]).toHaveProperty("eager_input_streaming", true);
  } finally {
    root.dispose();
  }
});

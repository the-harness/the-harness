import { expect, it, vi } from "vite-plus/test";
import { shallowRef } from "reactivity";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("uses an enabled default effort when off is first and propagates model defaults into modelScope", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  try {
    const [
      di,
      llm,
      modelApi,
      mock,
      piAi,
      providers,
      selection,
      sessionDigest,
      sessionManager,
      variants,
      web,
    ] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
      modules.load<typeof import("../../packages/pi-ai/src/index.ts")>("/packages/pi-ai/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      modules.load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts"),
      modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
      modules.load<typeof import("../../packages/variants/src/index.ts")>("/packages/variants/src/index.ts"),
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
    ]);

    const root = di.Scope.createRoot();
    try {
      root.provideAll([providers.ModelProviderManager]);
      let capturedEffort: unknown;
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
                catalogRefreshIntervalMs: 0,
                deductRelayCacheFromInput: false,
                models: [
                  {
                    id: "no-medium",
                    name: "No Medium",
                    contextWindow: 128_000,
                    maxTokens: 4_096,
                    vision: false,
                    reasoning: true,
                    efforts: ["off", "low", "high", "max"],
                  },
                  {
                    id: "median-only",
                    name: "Median Only",
                    contextWindow: 128_000,
                    maxTokens: 4_096,
                    vision: false,
                    reasoning: true,
                    efforts: ["off", "minimal", "low", "xhigh"],
                  },
                ],
              },
            }),
          ),
        );
      });
      await root.ready();

      const manager = root.get(providers.ModelProviderManager);
      const piModel = manager.models.find((m) => m.id === "custom/no-medium")!;
      expect(piModel.get(selection.ReasoningCapabilityField)).toEqual({
        supported: ["off", "low", "high", "max"],
        default: "high",
      });
      const medianModel = manager.models.find((m) => m.id === "custom/median-only")!;
      expect(medianModel.get(selection.ReasoningCapabilityField)).toEqual({
        supported: ["off", "minimal", "low", "xhigh"],
        default: "low",
      });

      const originalFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          thinking?: { type?: string };
          output_config?: { effort?: string };
        };
        capturedEffort = { thinking: body.thinking, output_config: body.output_config };
        return new Response('data: {"type":"message_stop"}\n\n', {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      });
      try {
        const stream = manager.getModelScope(piModel.id)!.get(modelApi.ModelService).stream({
          messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hi" })] })],
          usageSource: modelApi.UnknownModelUsageSource.create({}),
        });
        await Array.fromAsync(stream);
        await stream.result();
      } finally {
        vi.stubGlobal("fetch", originalFetch);
      }
      expect(capturedEffort).toMatchObject({
        thinking: { type: "enabled" },
      });
    } finally {
      root.dispose();
    }

    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);
    const sessionRoot = web.createServerScope();
    try {
      const observed: (boolean | string | undefined)[] = [];
      await sessionRoot.ready();
      sessionRoot
        .get(providers.ModelProviderManager)
        .createProviderScope("mock")
        .provide(
          providers.ModelProvider,
          di.createDescriptor(mock.ScriptedMockLlmProvider, {
            models: [
              modelApi.LlmModelInfo.create({
                id: brand("with-default"),
                provider: brand("mock"),
                name: "With Default",
              }).set(selection.ReasoningCapabilityField, {
                supported: ["off", "low", "high"],
                default: "high",
              }),
            ],
            handler: async (ctx) => {
              observed.push(ctx.request.options?.get(selection.ReasoningField));
              ctx.text("ok");
            },
          }),
        );

      const sessions = sessionRoot.get(sessionManager.SessionManager);
      const sessionId = brand<SessionId>("default-thinking-session");
      await sessions.create({ id: sessionId, draft: true });
      const sessionScope = sessions.sessions.get(sessionId)!.scope;
      await sessionScope.ready();
      sessionScope.get(sessionDigest.SessionDigestService).set(
        selection.sessionModelIdField,
        brand("with-default"),
      );

      const modelSelection = sessionScope.get(selection.ModelSelectionService);
      expect(
        modelSelection.modelScope?.getOptional(variants.ExtensibleFields)?.get(selection.ReasoningField),
      ).toBe("high");

      const stream = modelSelection.stream({
        messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hi" })] })],
        usageSource: modelApi.UnknownModelUsageSource.create({}),
      });
      await Array.fromAsync(stream);
      await stream.result();
      expect(observed).toEqual(["high"]);
    } finally {
      sessionRoot.dispose();
    }
  } finally {
    await modules.close();
  }
});

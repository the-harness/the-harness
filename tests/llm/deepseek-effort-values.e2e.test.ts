import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it.each([undefined, "xhigh"] as const)(
  "preserves discovered effort values in model choices and requests with default %s",
  async (defaultReasoningEffort) => {
    const modules = await createHarnessModules();
    try {
      const [deepseek, di, llm, providers, modelApi, selection] = await Promise.all([
        modules.load<typeof import("../../packages/deepseek/src/setups.ts")>("/packages/deepseek/src/setups.ts"),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
        modules.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts"),
      ]);
      const root = di.Scope.createRoot();
      try {
        root.provideAll([providers.ModelProviderManager]);
        const levels = ["minimal", "medium", "adaptive-custom"];
        if (defaultReasoningEffort === undefined) levels.push("xhigh");
        const requests: Record<string, unknown>[] = [];
        const metadata = {
          inputModalities: [modelApi.TextModality.create()], outputModalities: [modelApi.TextModality.create()],
          contextWindow: 128_000, maxTokens: 1_024,
        };
        root.setup(() => deepseek.useDeepSeekProvider({
          baseUrl: "https://fixture.invalid",
          apiKey: "",
          catalogRefreshIntervalMs: 0,
          defaultReasoningEffort,
          models: [
            { ...metadata, id: "deepseek-effort-fixture" },
            { ...metadata, id: "deepseek-default-only", reasoning: ["low", "high"] },
            { ...metadata, id: "explicit-toggle-default", reasoning: ["off", "low", "high"], defaultReasoning: true },
            { ...metadata, id: "boolean-only", reasoning: true },
            { ...metadata, id: "no-thinking" },
          ],
          fetch: async (input, init) => {
            const request = new Request(input, init);
            if (request.method === "GET") {
              return Response.json({ data: [
                {
                  id: "deepseek-effort-fixture",
                  thinking: { supported_types: ["enabled", "disabled"] },
                  effort: { supported_levels: levels, default_level: "medium" },
                },
                { id: "deepseek-default-only", effort: { default_level: "medium" } },
                { id: "no-thinking", thinking: { supported_types: ["disabled"] } },
              ] });
            }
            requests.push(await request.json() as Record<string, unknown>);
            return new Response('data: {"type":"message_stop"}\n\n');
          },
        }));
        const service = root.get(providers.ModelProviderManager);
        await expect.poll(() => service.models[0]?.get(selection.ReasoningCapabilityField)?.supported).toEqual(["off", ...levels]);
        expect(service.models[0]?.get(selection.ReasoningCapabilityField)).toEqual({
          supported: ["off", ...levels],
          default: defaultReasoningEffort ?? "medium",
        });
        expect(service.models[1]?.get(selection.ReasoningCapabilityField)?.default).toBe(defaultReasoningEffort ?? "medium");
        expect(service.models.find((model) => model.id === "deepseek/explicit-toggle-default")?.get(selection.ReasoningCapabilityField)?.default).toBe(defaultReasoningEffort ?? true);
        expect(service.models.find((model) => model.id === "deepseek/no-thinking")?.get(selection.ReasoningCapabilityField)?.default).toBeUndefined();
        const send = async (reasoning?: boolean | string, model = "deepseek/deepseek-effort-fixture") => {
          const options = new modelApi.ModelOptions().set(modelApi.MaxTokensField, 100);
          if (reasoning !== undefined) options.set(selection.ReasoningField, reasoning);
          const stream = service.getModelScope(model)!.get(modelApi.ModelService).stream({
            options,
            messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hello" })] })],
            usageSource: modelApi.UnknownModelUsageSource.create({}),
          });
          await Array.fromAsync(stream);
          expect((await stream.result()).stopReason).toBe("stop");
          return requests.at(-1)!;
        };
        expect(await send()).toMatchObject({
          thinking: { type: "enabled" },
          output_config: { effort: defaultReasoningEffort ?? "medium" },
        });
        expect(await send(undefined, "deepseek/deepseek-default-only")).toMatchObject({
          thinking: { type: "enabled" },
          output_config: { effort: defaultReasoningEffort ?? "medium" },
        });
        for (const model of ["deepseek/explicit-toggle-default", "deepseek/boolean-only"]) {
          const toggle = await send(undefined, model);
          expect(toggle.thinking).toEqual(model === "boolean-only" && defaultReasoningEffort === undefined
            ? undefined : { type: "enabled" });
          expect(toggle.output_config).toEqual(defaultReasoningEffort === undefined
            ? undefined : { effort: defaultReasoningEffort });
        }
        const disabled = await send(undefined, "no-thinking");
        expect(disabled.thinking).toBeUndefined();
        expect(disabled.output_config).toBeUndefined();
        for (const level of levels) {
          expect(await send(level)).toMatchObject({
            thinking: { type: "enabled" },
            output_config: { effort: level },
          });
        }
        for (const reasoning of [true, false, "off"] as const) {
          const request = await send(reasoning);
          expect(request.thinking).toEqual({ type: reasoning === true ? "enabled" : "disabled" });
          expect(request.output_config).toBeUndefined();
        }
      } finally {
        root.dispose();
      }
    } finally {
      await modules.close();
    }
  },
);

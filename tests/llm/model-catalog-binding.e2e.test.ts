import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("binds catalog IDs explicitly and preserves unknown capabilities through discovery and inference", async () => {
  const modules = await createHarnessModules();
  try {
    const [catalogApi, deepseek, di, llm, providers, modelApi, selection] = await Promise.all([
      modules.load<typeof import("../../packages/model-catalog/src/index.ts")>("/packages/model-catalog/src/index.ts"),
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
      const metadata = {
        context_window: 128_000, max_output_tokens: 1_024,
        input_modalities: ["text"], output_modalities: ["text"],
        thinking: { supported_types: ["disabled"] },
      };
      const fields = ["thinking", "input_modalities", "output_modalities", "context_window", "max_output_tokens"];
      const incomplete = fields.map((field) => {
        const row: Record<string, unknown> = { ...metadata, id: `missing-${field}` };
        delete row[field];
        return row;
      });
      let rows: readonly Record<string, unknown>[] = [
        { id: "deepseek-flash", effort: { supported_levels: ["medium"] } },
        { id: "deepseek-v4-pro" },
        { ...metadata, id: "deepseek-unbound", api_capabilities: { openai_chat_completions: {} } },
        { id: "opaque", future_metadata: { enabled: false } },
        { ...metadata, id: "toggle", thinking: { supported_types: ["enabled", "disabled"] } },
        { ...metadata, id: "always", thinking: { supported_types: ["enabled"] }, effort: { supported_levels: [] } },
        { ...metadata, id: "disabled" },
        { ...metadata, id: "unknown", thinking: { supported_types: ["auto"] }, input_modalities: ["document"] },
        { ...metadata, id: "empty", input_modalities: [], output_modalities: [] },
        { ...metadata, id: "large", context_window: 2_000_000, max_output_tokens: 500_000 },
        { ...metadata, id: "override", max_output_tokens: 500, effort: { supported_levels: ["high"], default_level: "high" } },
        ...incomplete,
      ];
      const staticConfig = {
        id: "static", name: "Local model", reasoning: false,
        inputModalities: [modelApi.TextModality.create()], outputModalities: [modelApi.TextModality.create()],
        contextWindow: 128_000, maxTokens: 512,
      };
      const requests: Record<string, unknown>[] = [];
      const fetcher: typeof fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.method === "GET") return Response.json({ data: rows });
        requests.push(await request.json() as Record<string, unknown>);
        return new Response('data: {"type":"message_stop"}\n\n');
      };
      root.setup(() => {
        const options = { baseUrl: "https://fixture.invalid", apiKey: "", catalogRefreshIntervalMs: 0, fetch: fetcher };
        deepseek.useDeepSeekProvider({ ...options, id: "defaults" });
        deepseek.useDeepSeekProvider({ ...options, id: "explicit", models: [
          ...["opaque", "toggle", "always", "disabled", "unknown", "empty", "large"].map((id) => ({ id })),
          { id: "override", maxTokens: 77, reasoning: false, defaultReasoning: false },
          staticConfig,
          ...fields.map((field) => ({ id: `missing-${field}` })),
        ] });
        deepseek.useDeepSeekProvider({ ...options, id: "none", models: [] });
      });
      const manager = root.get(providers.ModelProviderManager);
      const catalogs = ["defaults", "explicit", "none"].map((id) => manager.providers.get(id)!.get(catalogApi.ModelCatalogService));
      await Promise.all(catalogs.map((catalog) => catalog.refresh()));
      const service = root.get(providers.ModelProviderManager);
      const models = (provider: string) => service.models.filter((model) => model.provider === provider);
      expect(models("defaults").map((model) => model.id)).toEqual(["defaults/deepseek-flash", "defaults/deepseek-v4-pro"]);
      expect(models("none")).toEqual([]);
      expect(models("defaults")[0]?.get(selection.ReasoningCapabilityField)).toEqual({ supported: ["medium"], default: undefined });
      expect(models("defaults")[1]?.get(selection.ReasoningCapabilityField)).toEqual({ supported: ["off", "low", "high", "max"], default: "high" });
      const explicit = models("explicit");
      const find = (id: string) => explicit.find((model) => model.id === `explicit/${id}`)!;
      expect(explicit.map((model) => model.id)).toEqual([
        "explicit/toggle",
        "explicit/disabled",
        "explicit/empty",
        "explicit/large",
        "explicit/override",
        "explicit/static",
      ]);
      expect(find("toggle").get(selection.ReasoningCapabilityField)).toEqual({ supported: true, default: undefined });
      expect(find("disabled").get(selection.ReasoningCapabilityField)).toEqual({ supported: false, default: undefined });
      expect(find("empty").get(modelApi.ModelInputModalitiesField)).toEqual([]);
      expect(find("empty").get(modelApi.ModelOutputModalitiesField)).toEqual([]);
      expect(find("large").get(modelApi.ModelContextWindowField)).toBe(2_000_000);
      expect(find("large").get(modelApi.ModelMaxTokensField)).toBe(500_000);
      expect(find("override").get(modelApi.ModelMaxTokensField)).toBe(77);
      expect(find("override").get(selection.ReasoningCapabilityField)).toEqual({ supported: false, default: false });
      expect(find("static").name).toBe("Local model");
      expect(catalogs[1]!.models).toEqual(rows);

      const send = async (provider: string, model: string, maxTokens?: number, reasoning?: string) => {
        const scope = service.getModelScope(`${provider}/${model}`);
        if (!scope) throw new Error(`unknown model '${provider}/${model}'`);
        const options = new modelApi.ModelOptions();
        let hasOptions = false;
        if (maxTokens !== undefined) {
          options.set(modelApi.MaxTokensField, maxTokens);
          hasOptions = true;
        }
        if (reasoning !== undefined) {
          options.set(selection.ReasoningField, reasoning);
          hasOptions = true;
        }
        const stream = scope.get(modelApi.ModelService).stream({
          options: hasOptions ? options : undefined,
          messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hello" })] })],
          usageSource: modelApi.UnknownModelUsageSource.create({}),
        });
        await Array.fromAsync(stream);
        return stream.result();
      };
      for (const id of ["opaque", "always", "unknown", ...fields.map((field) => `missing-${field}`)]) {
        expect(service.getModelScope(`explicit/${id}`)).toBeUndefined();
      }
      expect(requests).toEqual([]);
      for (const id of ["toggle", "disabled"]) {
        expect((await send("explicit", id)).stopReason).toBe("stop");
        expect(requests.at(-1)).not.toHaveProperty("thinking");
        expect(requests.at(-1)).not.toHaveProperty("output_config");
      }
      expect((await send("explicit", "large")).stopReason).toBe("stop");
      expect(requests.at(-1)?.max_tokens).toBe(500_000);
      expect((await send("explicit", "override")).stopReason).toBe("stop");
      expect(requests.at(-1)).toMatchObject({ max_tokens: 77, thinking: { type: "disabled" } });
      expect((await send("defaults", "deepseek-flash")).stopReason).toBe("stop");
      expect(requests.at(-1)).not.toHaveProperty("thinking");
      expect((await send("defaults", "deepseek-flash", undefined, "medium")).stopReason).toBe("stop");
      expect(requests.at(-1)).toMatchObject({ thinking: { type: "enabled" }, output_config: { effort: "medium" } });

      rows = [{ ...metadata, id: "opaque", future_metadata: { enabled: false } }];
      await catalogs[1]!.refresh();
      expect(models("explicit").map((model) => model.id)).toEqual(["explicit/opaque", "explicit/static"]);
      expect((await send("explicit", "opaque")).stopReason).toBe("stop");
      expect(catalogs[1]!.models).toEqual(rows);

      rows = [];
      await Promise.all(catalogs.map((catalog) => catalog.refresh()));
      expect(models("defaults")).toEqual([]);
      expect(models("explicit")).toEqual([expect.objectContaining(staticConfig)]);
      expect(await send("explicit", "opaque", 100)).toMatchObject({ stopReason: "error" });
    } finally {
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});

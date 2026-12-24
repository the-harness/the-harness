import { createServer } from "node:http";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("discovers provider catalog metadata through chat RPC without routing other models to DeepSeek", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  let status = 200;
  let timedOut = false;
  const initialBody = { object: "list", data: [
    { id: "vendor/basic-data", object: "model", created: 123, owned_by: "gateway" },
    {
      id: "vendor/gpt-data",
      name: "Gateway GPT",
      description: "Fixture model",
      context_window: 300_000,
      max_output_tokens: 48_000,
      input_modalities: ["text", "image"],
      output_modalities: ["text"],
      tool_calls: true,
      thinking: { supported_types: ["enabled"], budget_range: { min: 0, max: 8_192 } },
      effort: {
        supported_levels: ["low", "medium", "high", "xhigh", "max"], default_level: "medium",
        future_options: { automatic: true },
      },
      future_capability: { enabled: false, limit: 0, mode: null, items: [] },
      contextWindow: "opaque-provider-field",
      raw: { wire_field: true },
      api_capabilities: { anthropic_messages: { system_prompt_update: "in-history" } },
    },
    {
      id: "deepseek-flash",
      name: "Remote Flash",
      context_window: 128_000,
      max_output_tokens: 8_000,
      thinking: { supported_types: ["enabled"] },
      effort: { supported_levels: ["low", "high"], default_level: "low" },
      api_capabilities: { anthropic_messages: { system_prompt_update: "leading-only" } },
    },
    { id: "deepseek-v4-pro" },
    { id: "vendor/deepseek-disabled-data", thinking: { supported_types: ["disabled"] } },
    { id: "deepseek-toggle-only", thinking: { supported_types: ["enabled", "disabled"] }, effort: { supported_levels: [] } },
    { id: "deepseek-always-thinking", thinking: { supported_types: ["enabled"] }, effort: { supported_levels: [] } },
  ] };
  let body: unknown = initialBody;
  let releaseInitial!: () => void;
  const initialResponse = new Promise<void>((resolve) => { releaseInitial = resolve; });
  const requests: { url: string; authorization?: string }[] = [];
  const messages: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET") {
      requests.push({ url: request.url!, authorization: request.headers.authorization });
      if (requests.length === 1) await initialResponse;
      if (status === 0) {
        response.once("close", () => { timedOut = true; });
        return;
      }
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    } else {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      messages.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end('data: {"type":"message_stop"}\n\n');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const [web, deepseek, llm, providers, modelApi, transport, catalogApi] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/deepseek/src/setups.ts")>("/packages/deepseek/src/setups.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      modules.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      modules.load<typeof import("../../packages/model-catalog/src/index.ts")>("/packages/model-catalog/src/index.ts"),
    ]);
    const { watchSyncEffect } = await modules.load<typeof import("reactivity")>("reactivity");
    const address = server.address() as { port: number };
    const root = web.createServerScope({ mockLlm: true });
    try {
      const observed: string[][] = [];
      const models = root.get(providers.ModelProviderManager);
      root.run(() => watchSyncEffect(() => {
        observed.push(models.models.map(({ provider, id }) => `${provider}/${id}`));
      }));
      expect(observed.at(-1)).not.toContain("gateway/deepseek-flash");
      root.setup(() => deepseek.useDeepSeekProvider({
        id: "gateway",
        baseUrl: `http://127.0.0.1:${address.port}/gateway/v1`,
        catalogUrl: `http://127.0.0.1:${address.port}/catalog/models?client=fixture`,
        apiKey: "sk-fixture",
      }));
      expect(observed.at(-1)).toContain("gateway/deepseek-flash");
      const providerScope = root.get(providers.ModelProviderManager).providers.get("gateway")!;
      const provider = providerScope.get(providers.ModelProvider);
      const catalog = providerScope.get(catalogApi.ModelCatalogService);
      const list = async () => {
        const iter = serverCalls(root.get(transport.ServerTransport), ownerMeta)
          .handleStream("/sync/modelSelection.models", [], undefined)[Symbol.asyncIterator]();
        const first = await iter.next();
        await iter.return?.();
        return (first.value as { value: unknown }).value;
      };
      const initial = await list() as readonly { id: string; provider: string }[];
      expect(initial.filter((model) => model.provider === "gateway").map((model) => model.id))
        .toEqual(["gateway/deepseek-flash", "gateway/deepseek-v4-pro"]);
      expect(catalog.models).toBeUndefined();
      await expect.poll(() => requests.length).toBe(1);
      expect(await list()).toEqual(initial);
      releaseInitial();
      await expect.poll(() => catalog.models?.length).toBe(7);
      const choices = await list() as readonly { id: string; provider: string }[];
      expect(await list()).toEqual(choices);
      expect(requests).toEqual([{
        url: "/catalog/models?client=fixture",
        authorization: "Bearer sk-fixture",
      }]);
      expect(catalog.models).toHaveLength(7);
      expect(catalog.models).toEqual(initialBody.data);
      expect(choices.filter((model) => model.provider === "gateway")).toEqual([
        {
          id: "gateway/deepseek-flash", provider: "gateway", name: "Remote Flash",
          reasoning: ["low", "high"], defaultReasoning: "low",
          contextWindow: 128_000, maxTokens: 8000,
          capabilities: [
            { id: "reasoning", label: "Reasoning" },
            { id: "tools", label: "Tool calling" },
            { id: "core:llm:modality:image", label: "Image input", icon: "i-codicon-device-camera" },
            { id: "core:llm:modality:pdf", label: "PDF input", icon: "i-codicon-file-pdf" },
          ],
        },
        {
          id: "gateway/deepseek-v4-pro", provider: "gateway", name: "DeepSeek-V4-Pro",
          reasoning: ["off", "low", "high", "max"], defaultReasoning: "high",
          contextWindow: 1_048_576, maxTokens: 256_000,
          capabilities: [{ id: "reasoning", label: "Reasoning" }, { id: "tools", label: "Tool calling" }],
        },
      ]);
      expect(provider.models[0]?.get(modelApi.ModelContextWindowField)).toBe(128_000);
      expect(provider.models[0]?.get(modelApi.ModelMaxTokensField)).toBe(8_000);
      const llmSystemPrompt = await modules.load<typeof import("../../packages/llm-system-prompt/src/index.ts")>("/packages/llm-system-prompt/src/index.ts");
      expect(provider.models[0]?.get(llmSystemPrompt.ModelSystemPromptUpdateField)).toBe("leading-only");
      const send = async (model: string) => {
        const modelId = `gateway/${model}`;
        const scope = root.get(providers.ModelProviderManager).getModelScope(modelId);
        if (!scope) throw new Error(`unknown model '${modelId}'`);
        const stream = scope.get(modelApi.ModelService).stream({
          messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hello" })] })],
          usageSource: modelApi.UnknownModelUsageSource.create({}),
        });
        await Array.fromAsync(stream);
        return stream.result();
      };
      expect((await send("deepseek-flash")).stopReason).toBe("stop");
      expect(messages.at(-1)).toMatchObject({ thinking: { type: "enabled" }, output_config: { effort: "low" }, max_tokens: 8_000 });
      for (const id of ["vendor/gpt-data", "vendor/deepseek-disabled-data", "deepseek-toggle-only", "deepseek-always-thinking"]) {
        await expect(send(id)).rejects.toThrow(`unknown model 'gateway/${id}'`);
      }
      expect(messages).toHaveLength(1);

      status = 0;
      const refreshing = catalog.refresh(AbortSignal.timeout(50));
      const rejected = expect(refreshing).rejects.toMatchObject({ name: "TimeoutError" });
      expect(await list()).toEqual(choices);
      await rejected;
      await expect.poll(() => timedOut).toBe(true);
      status = 503;
      await expect(catalog.refresh()).rejects.toThrow("HTTP 503");
      expect(await list()).toEqual(choices);
      status = 200;
      body = { models: [] };
      await expect(catalog.refresh()).rejects.toThrow("no 'data' array");
      expect(await list()).toEqual(choices);
      const malformedFields = {
        id: "deepseek-flash", name: 42, context_window: "128000", max_output_tokens: -1,
        thinking: { supported_types: "disabled" },
        effort: { supported_levels: "low", default_level: 0 },
        input_modalities: null, output_modalities: false,
      };
      body = { data: [malformedFields] };
      await catalog.refresh();
      expect(catalog.models).toEqual([malformedFields]);
      expect(provider.models).toEqual([]);
      await expect(send("deepseek-flash")).rejects.toThrow("unknown model 'gateway/deepseek-flash'");
      expect(messages).toHaveLength(1);
      body = { data: [] };
      await catalog.refresh();
      const empty = await list() as readonly { provider: string }[];
      expect(empty.some((model) => model.provider === "gateway")).toBe(false);
      expect(empty.some((model) => model.provider !== "gateway")).toBe(true);
      expect(catalog.models).toEqual([]);
      expect(provider.models).toEqual([]);
      await expect(send("deepseek-flash")).rejects.toThrow("unknown model 'gateway/deepseek-flash'");
      expect(messages).toHaveLength(1);
    } finally {
      root.dispose();
    }
  } finally {
    releaseInitial();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.unstubAllEnvs();
    await modules.close();
  }
}, 15_000);

it("uses the public DeepSeek endpoint and the key passed to the Web scope", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", "ambient-fixture-key");
  vi.stubEnv("DEEPSEEK_BASE_URL", "unused");
  vi.stubEnv("DEEPSEEK_CATALOG_URL", "unused");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "unrelated-fixture-token");
  try {
    const web = await modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
      "/apps/web/src/server/scope.ts",
    );
    const fetchCatalog = vi.fn<typeof fetch>(async () => Response.json({ data: [] }));
    vi.stubGlobal("fetch", fetchCatalog);
    const root = web.createServerScope({ deepSeekApiKey: "web-fixture-key" });
    try {
      await expect.poll(() => fetchCatalog.mock.calls
        .filter(([url]) => String(url) === "https://api.deepseek.com/models")
        .map(([, request]) => new Headers(request?.headers).get("authorization")),
      ).toEqual(["Bearer web-fixture-key"]);
    } finally {
      root.dispose();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await modules.close();
  }
});

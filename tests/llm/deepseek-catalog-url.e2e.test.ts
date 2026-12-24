import { createServer } from "node:http";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it.each([
  {
    name: "uses an explicit catalog endpoint independently of the messages path",
    apiKey: "sk-fixture",
    basePath: "/tenant/anthropic/v1",
    catalogPath: "/directory/list?client=caller%2F1&region=test",
    expectedPath: "/directory/list?client=caller%2F1&region=test",
  },
  {
    name: "preserves the configured base path and existing catalog query",
    apiKey: "sk-fixture",
    basePath: "/tenant/anthropic/v1/?client=caller%2F2&region=test",
    catalogPath: undefined,
    expectedPath: "/tenant/anthropic/v1/models?client=caller%2F2&region=test",
  },
  {
    name: "appends models to the API root without adding a client query",
    apiKey: "sk-fixture",
    basePath: "/tenant/v1",
    catalogPath: undefined,
    expectedPath: "/tenant/v1/models",
  },
  {
    name: "leaves the catalog request unauthenticated when no credential is passed",
    basePath: "/tenant/anthropic/v1",
    catalogPath: undefined,
    expectedPath: "/tenant/anthropic/v1/models",
  },
])("$name", async ({ apiKey, basePath, catalogPath, expectedPath }) => {
  const modules = await createHarnessModules();
  const requests: { method: string; url: string; authorization?: string }[] = [];
  const server = createServer((request, response) => {
    requests.push({
      method: request.method!,
      url: request.url!,
      authorization: request.headers.authorization,
    });
    request.resume();
    if (request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ id: "deepseek-url-fixture", name: "Remote fixture" }] }));
    } else {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end('data: {"type":"message_stop"}\n\n');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("DEEPSEEK_API_KEY", "ambient-fixture-key");
  try {
    const [deepseek, di, llm, providers, modelApi] = await Promise.all([
      modules.load<typeof import("../../packages/deepseek/src/setups.ts")>("/packages/deepseek/src/setups.ts"),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      modules.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
    ]);
    const { port } = server.address() as { port: number };
    const origin = `http://127.0.0.1:${port}`;
    const root = di.Scope.createRoot();
    try {
      root.provideAll([providers.ModelProviderManager]);
      root.setup(() => deepseek.useDeepSeekProvider({
        baseUrl: origin + basePath,
        catalogUrl: catalogPath === undefined ? undefined : origin + catalogPath,
        apiKey,
        catalogRefreshIntervalMs: 0,
        models: [{
          id: "deepseek-url-fixture", maxTokens: 100, contextWindow: 128_000, reasoning: false,
          inputModalities: [modelApi.TextModality.create()], outputModalities: [modelApi.TextModality.create()],
        }],
      }));
      const service = root.get(providers.ModelProviderManager);
      await expect.poll(() => service.models[0]?.name).toBe("Remote fixture");
      expect(requests).toEqual([{
        method: "GET", url: expectedPath, authorization: apiKey ? `Bearer ${apiKey}` : undefined,
      }]);
      if (catalogPath !== undefined) {
        const stream = service
          .getModelScope("deepseek/deepseek-url-fixture")!
          .get(modelApi.ModelService)
          .stream({
            messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hello" })] })],
            usageSource: modelApi.UnknownModelUsageSource.create({}),
        });
        await Array.fromAsync(stream);
        expect((await stream.result()).stopReason).toBe("stop");
        expect(requests[1]).toEqual({
          method: "POST", url: "/tenant/anthropic/v1/messages", authorization: "Bearer sk-fixture",
        });
      }
    } finally {
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await modules.close();
  }
});

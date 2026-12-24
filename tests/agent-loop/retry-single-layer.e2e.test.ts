import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vite-plus/test";
import { brand } from "../../packages/brand/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("enforces a single AgentLoop retry budget without regex misclassification or empty-pending swallowing", async () => {
  const modules = await createHarnessModules();
  let mode: "server-error" | "bad-request-stream-word" = "server-error";
  let requestCount = 0;

  const server = createServer((request, response) => {
    request.resume();
    request.once("end", () => {
      requestCount += 1;
      if (mode === "server-error") {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "transient upstream 500" } }));
        return;
      }
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ error: { message: "invalid stream parameter over network" } }),
      );
    });
  });

  try {
    const [
      agent,
      agentSetups,
      context,
      deepseek,
      deepseekSetups,
      di,
      linkedTree,
      llm,
      providers,
      retrySetups,
      selection,
      sqlite,
    ] = await Promise.all([
      modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
        "/packages/agent-loop/src/index.ts",
      ),
      modules.load<typeof import("../../packages/agent-loop/src/setups.ts")>(
        "/packages/agent-loop/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      ),
      modules.load<typeof import("../../packages/deepseek/src/index.ts")>(
        "/packages/deepseek/src/index.ts",
      ),
      modules.load<typeof import("../../packages/deepseek/src/setups.ts")>(
        "/packages/deepseek/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
      ),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      modules.load<typeof import("../../packages/llm-retry/src/setups.ts")>(
        "/packages/llm-retry/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
        "/packages/model-selection/src/index.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
    ]);

    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    const root = di.Scope.createRoot();
    try {
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        linkedTree.LinkedTree,
        providers.ModelProviderManager,
      ]);
      root.setup(() =>
        deepseekSetups.useDeepSeekProvider({
          catalogRefreshIntervalMs: false,
          baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          apiKey: "loopback-key",
          models: [{ ...deepseek.DEEPSEEK_DEFAULT_MODELS[0]!, id: "fixture-model" }],
        }),
      );

      const session = root.createChild({ id: "session" });
      session.provideAll([context.Context, selection.ModelSelectionService, agent.AgentLoop]);
      await session.ready();
      session.get(selection.ModelSelectionService).select("deepseek/fixture-model");

      const retryEvents: unknown[] = [];
      session.setup(() => {
        agentSetups.useAgentLoop();
        retrySetups.useAgentLoopRetryOutputHook();
        retrySetups.useAgentLoopRetryErrorHook({
          maxRetries: 1,
          onRetry: (event) => retryEvents.push(event),
        });
      });

      const transcript = session.get(context.Context);
      const loop = session.get(agent.AgentLoop);

      // 1. Single-layer retry budget: 1 initial attempt + 1 retry = 2 HTTP requests (no 4x inner multiplication).
      transcript.pending.push(
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "hello" })],
        }),
      );
      await expect.poll(() => transcript.state.get(agent.StopField) !== undefined).toBe(true);
      await expect.poll(() => loop.isRunning.value).toBe(false);
      expect(requestCount).toBe(2);
      expect(retryEvents).toHaveLength(1);

      // 2. Non-retryable 400 mentioning "stream" / "network" must not be retried by regex fallback.
      mode = "bad-request-stream-word";
      requestCount = 0;
      retryEvents.length = 0;
      transcript.state.delete(agent.StopField);
      await expect.poll(() => transcript.state.get(agent.StopField) !== undefined).toBe(true);
      await expect.poll(() => loop.isRunning.value).toBe(false);
      expect(requestCount).toBe(1);
      expect(retryEvents).toHaveLength(0);

      // 3. When pending is empty, a retryable error must stop instead of sleeping and silently disappearing.
      mode = "server-error";
      requestCount = 0;
      retryEvents.length = 0;
      transcript.pending.splice(0, transcript.pending.length);
      transcript.state.delete(agent.StopField);
      await loop.run();
      expect(requestCount).toBe(1);
      expect(retryEvents).toHaveLength(0);
      expect(transcript.state.get(agent.StopField)).toBeDefined();
    } finally {
      root.dispose();
    }
  } finally {
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await modules.close();
  }
}, 20_000);

it("marks pi-ai mid-stream disconnect after HTTP 200 as retryable while keeping quota 429 non-retryable", async () => {
  const modules = await createHarnessModules();
  let mode: "mid-stream-disconnect" | "quota-429" = "mid-stream-disconnect";
  let requestCount = 0;

  const server = createServer((request, response) => {
    request.resume();
    request.once("end", () => {
      requestCount += 1;
      if (mode === "quota-429") {
        response.writeHead(429, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            error: { message: "You exceeded your current quota, insufficient_quota" },
          }),
        );
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "fixture",
          choices: [{ index: 0, delta: { role: "assistant", content: "partial" }, finish_reason: null }],
        })}\n\n`,
      );
      setTimeout(() => {
        response.socket?.destroy();
      }, 20);
    });
  });

  try {
    const [configured, di, llm, model, providers, reactivity] = await Promise.all([
      modules.load<typeof import("../../packages/pi-ai/src/index.ts")>(
        "/packages/pi-ai/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model/src/index.ts")>(
        "/packages/model/src/index.ts",
      ),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      modules.load<typeof import("reactivity")>(
        "/packages/pi-ai/node_modules/reactivity/dist/index.js",
      ),
    ]);

    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    const root = di.Scope.createRoot();
    try {
      const runtime = reactivity.shallowRef({
        summary: {
          id: brand<import("../../packages/model/src/index.ts").ModelProviderId>("configured"),
          name: "Fixture",
          protocol: "openai-completions" as const,
          baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
          revision: "1",
          hasApiKey: false,
          models: [
            {
              id: "fixture",
              name: "Fixture",
              contextWindow: 128_000,
              maxTokens: 100,
              reasoning: false,
              vision: false,
            },
          ],
        },
      });
      root.provide(di.createDescriptor(configured.ConfiguredLlmProvider, runtime));
      const scope = root.createChild();
      scope.setup(() => root.get(providers.ModelProvider).setupModel(brand("configured/fixture")));
      await scope.ready();
      const service = scope.get(model.ModelService);

      const disconnected = service.stream({
        messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] })],
        usageSource: model.UnknownModelUsageSource.create({}),
      });
      await Array.fromAsync(disconnected);
      const disconnectResult = await disconnected.result();
      expect(requestCount).toBe(1);
      expect(disconnectResult.error).toBeDefined();
      expect(disconnectResult.error?.retry).toBeDefined();

      mode = "quota-429";
      requestCount = 0;
      const quota = service.stream({
        messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] })],
        usageSource: model.UnknownModelUsageSource.create({}),
      });
      await Array.fromAsync(quota);
      const quotaResult = await quota.result();
      expect(requestCount).toBe(1);
      expect(quotaResult.error).toBeDefined();
      expect(quotaResult.error?.retry).toBeUndefined();
    } finally {
      root.dispose();
    }
  } finally {
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await modules.close();
  }
}, 20_000);

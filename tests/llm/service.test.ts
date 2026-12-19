import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { AssistantMessage, Message } from "../../packages/llm/src/message.ts";
import type { LlmChunk } from "../../packages/llm/src/chunk.ts";
import type { LlmStream } from "../../packages/llm/src/types.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";
import { errorResponse, textResponse } from "../helpers/llm-fixtures.ts";

type AuthModule = typeof import("../../packages/auth/src/index.ts");
type DeepSeekModule = typeof import("../../packages/deepseek/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type LlmToolUpdateModule = typeof import("../../packages/llm-tool-update/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ReactivityModule = typeof import("reactivity");
type Scope = import("../../packages/di/src/index.ts").Scope;

let harness: HarnessModules;
let auth: AuthModule;
let deepseek: DeepSeekModule;
let di: DiModule;
let llm: LlmModule;
let llmToolUpdate: LlmToolUpdateModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let reactivity: ReactivityModule;
let modelApi: typeof import("../../packages/model/src/index.ts");
let userMessage: Message;

beforeAll(async () => {
  harness = await createHarnessModules();
  [auth, deepseek, di, llm, llmToolUpdate, mockLlm, modelProvider, modelApi, reactivity] = await Promise.all([
    harness.load<AuthModule>("/packages/auth/src/index.ts"),
    harness.load<DeepSeekModule>("/packages/deepseek/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<LlmToolUpdateModule>("/packages/llm-tool-update/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
    harness.load<ReactivityModule>("reactivity"),
  ]);
  userMessage = llm.UserMessage.create({
    content: [llm.TextBlock.create({ text: "hello" })],
  });
});

afterAll(async () => {
  await harness.close();
});

function createRoot() {
  const root = di.Scope.createRoot();
  root.provideAll([modelProvider.ModelProviderManager]);
  return {
    root,
    manager: root.get(modelProvider.ModelProviderManager),
    service: root.get(modelProvider.ModelProviderManager),
  };
}

function streamModel(
  service: InstanceType<ModelProviderModule["ModelProviderManager"]>,
  request: { readonly model: string; readonly messages: readonly unknown[]; readonly tools?: readonly unknown[] },
) {
  const scope = service.getModelScope(request.model);
  if (!scope) throw new Error(`unknown model '${request.model}'`);
  return scope.get(modelApi.ModelService).stream(request as never);
}

function mockProvider(id: ModelProviderId, models: readonly { id: string; name?: string }[]) {
  return di.createDescriptor(mockLlm.ScriptedMockLlmProvider, { providerId: id, models });
}

function registerScoped(
  manager: InstanceType<ModelProviderModule["ModelProviderManager"]>,
  id: ModelProviderId,
  models: readonly { id: string; name?: string }[],
) {
  const scope = manager.createProviderScope(id);
  reactivity.onScopeDispose(() => scope.dispose());
  scope.provide(modelProvider.ModelProvider, mockProvider(id, models));
  return scope;
}

function registerDeepSeek(
  manager: InstanceType<ModelProviderModule["ModelProviderManager"]>,
  fetch: typeof globalThis.fetch,
) {
  const scope = manager.createProviderScope(brand<ModelProviderId>("local"));
  scope.provideAll([
    di.createDescriptor(auth.ApiKeyAuthService, { apiKey: "test-key" }),
    di.createDescriptor(deepseek.DeepSeekLlmProvider, {
      baseUrl: "https://api.test/v1",
      headers: { "X-Provider": "provider" },
      models: [{
        id: "chat", name: "Chat", contextWindow: 2_000, maxTokens: 200, reasoning: false,
        inputModalities: [modelApi.TextModality.create()], outputModalities: [modelApi.TextModality.create()],
      }],
      fetch,
    }),
  ]);
  return scope;
}

async function drain(stream: LlmStream) {
  for await (const _chunk of stream) {
    // Providers produce chunks lazily, and result() only settles once the stream runs.
  }
  return stream.result();
}

describe("provider registration", () => {
  it("lists registered models and resolves them by id", () => {
    const { root, manager, service } = createRoot();
    try {
      manager
        .create({ id: "local" })
        .provide(modelProvider.ModelProvider,
          di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
            providerId: brand<ModelProviderId>("local"),
            models: [{ id: "chat", name: "Chat", contextWindow: 2_000, maxTokens: 200 }, { id: "small" }],
          }),
        );

      expect(service.models.map((model) => `${model.provider}/${model.id}`)).toEqual([
        "local/chat",
        "local/small",
      ]);
      expect(service.models.filter((model) => model.provider === "local")).toHaveLength(2);
      expect(service.models.filter((model) => model.provider === "missing")).toEqual([]);
      expect(service.models.find((model) => model.id === "chat")).toMatchObject({
        id: "chat",
        provider: "local",
        name: "Chat",
        contextWindow: 2_000,
        maxTokens: 200,
      });
      expect(service.models.find((model) => model.id === "missing")).toBeUndefined();
    } finally {
      root.dispose();
    }
  });

  it("does not let a stale HMR registration remove its replacement", async () => {
    const { root, manager, service } = createRoot();
    try {
      const generation = reactivity.ref(0);
      const scopes: Scope[] = [];
      root.setup(() => {
        const name = di.trackSetupDependency(() => generation.value) === 0 ? "first" : "second";
        scopes.push(
          registerScoped(
            di.inject(modelProvider.ModelProviderManager),
            brand<ModelProviderId>("local"),
            [{ id: name }],
          ),
        );
      });
      expect(service.models.map((model) => model.id)).toEqual(["first"]);

      generation.value++;
      await expect.poll(() => scopes.length).toBe(2);
      const [first, second] = scopes as [Scope, Scope];

      first.dispose();
      expect(manager.providers.get("local")).toBe(second);
      expect(service.models.map((model) => model.id)).toEqual(["second"]);

      second.dispose();
      expect(service.models).toEqual([]);
    } finally {
      root.dispose();
    }
  });

  it("unregisters a whole batch and rejects work after disposal", () => {
    const { root, manager, service } = createRoot();
    const batch = root.run(() => reactivity.effectScope());
    batch.run(() => {
      registerScoped(
        manager,
        brand<ModelProviderId>("local"),
        [{ id: "chat" }, { id: "small" }],
      );
      registerScoped(manager, brand<ModelProviderId>("second"), [{ id: "other" }]);
    });
    try {
      expect(service.models).toHaveLength(3);
      batch.stop();
      batch.stop();
      expect(service.models).toEqual([]);
    } finally {
      root.dispose();
    }

    expect(() => manager.createProviderScope(brand<ModelProviderId>("local"))).toThrow(
      "has been disposed",
    );
    expect(() => streamModel(service, { model: brand<ModelId>("chat"), messages: [] })).toThrow(
      "unknown model 'chat'",
    );
    expect(() => root.dispose()).not.toThrow();
  });
});

describe("streaming through a real provider adapter", () => {
  it("sends the request and maps the SSE response into chunks and a final message", async () => {
    const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
    const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      requests.push({
        url: request.url,
        headers: request.headers,
        body: (await request.json()) as Record<string, unknown>,
      });
      return textResponse(["Hello", " world"], { input_tokens: 5, output_tokens: 2 });
    };
    const { root, manager, service } = createRoot();
    try {
      registerDeepSeek(manager, fetch);
      const stream = streamModel(service, {
        model: "local/chat",
        messages: [
          llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "be concise" })] }),
          llmToolUpdate.AddToolMessage.create({
            tool: llm.FunctionToolDeclaration.create({
              name: "read",
              description: "Read a file",
              parameters: { type: "object", properties: { path: { type: "string" } } },
            }),
          }),
          userMessage,
        ],
      });

      const received: LlmChunk[] = [];
      for await (const chunk of stream) received.push(chunk);
      const result = await stream.result();

      expect(requests).toHaveLength(1);
      const request = requests[0]!;
      expect(request.url).toBe("https://api.test/v1/messages");
      expect(request.headers.get("authorization")).toBe("Bearer test-key");
      expect(request.body).toMatchObject({
        model: "chat",
        stream: true,
        max_tokens: 200,
        system: "be concise",
        messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        tools: [{ name: "read", description: "Read a file" }],
      });

      expect(received.filter((chunk) => chunk instanceof llm.TextDeltaChunk)).toEqual([
        llm.TextDeltaChunk.create({ index: 0, delta: "Hello" }),
        llm.TextDeltaChunk.create({ index: 0, delta: " world" }),
      ]);
      const finish = received.at(-1) as InstanceType<typeof llm.StreamFinishChunk>;
      expect(finish).toBeInstanceOf(llm.StreamFinishChunk);
      expect(finish.response.stopReason).toBe("stop");
      expect(finish.response.usage?.get(llm.InputTokensField)).toBe(5);
      expect(finish.response.usage?.get(llm.OutputTokensField)).toBe(2);
      expect(finish.response.usage?.get(llm.CacheReadTokensField)).toBeUndefined();
      expect(finish.response.usage?.get(llm.CacheWriteTokensField)).toBeUndefined();
      expect(finish.response.message).toBeInstanceOf(llm.AssistantMessage);
      expect(finish.response.message.provider).toBe("local");
      expect(finish.response.message.model).toBe("chat");
      expect(finish.response.message.content).toEqual([
        llm.TextBlock.create({ text: "Hello world" }),
      ]);
      expect(result.message).toBeInstanceOf(llm.AssistantMessage);
    } finally {
      root.dispose();
    }
  });

  it("surfaces provider HTTP failures as error responses instead of throwing from result", async () => {
    const { root, manager, service } = createRoot();
    try {
      registerDeepSeek(manager, async () => errorResponse("invalid api key", 401));
      const stream = streamModel(service, {
        model: "local/chat",
        messages: [userMessage],
      });
      const result = await drain(stream);

      expect(result.stopReason).toBe("error");
      expect(result.error?.message).toContain("invalid api key");
      expect(result.message.content).toEqual([]);
    } finally {
      root.dispose();
    }
  });

  it("applies provider-level headers to requests", async () => {
    const seen: Headers[] = [];
    const { root, manager, service } = createRoot();
    try {
      registerDeepSeek(manager, async (input, init) => {
        seen.push(new Request(input, init).headers);
        return textResponse("ok");
      });
      await drain(streamModel(service, { model: "local/chat", messages: [userMessage] }));
      expect(seen[0]!.get("x-provider")).toBe("provider");
    } finally {
      root.dispose();
    }
  });

  it("rejects immediately for an unregistered model", async () => {
    let fetched = 0;
    const { root, manager, service } = createRoot();
    try {
      registerDeepSeek(manager, async () => {
        fetched++;
        return textResponse("unused");
      });
      expect(() => streamModel(service, { model: "missing/chat", messages: [] })).toThrow(
        "unknown model 'missing/chat'",
      );
      expect(() => streamModel(service, { model: "local/missing", messages: [userMessage] })).toThrow(
        "unknown model 'local/missing'",
      );
      expect(fetched).toBe(0);
    } finally {
      root.dispose();
    }
  });
});

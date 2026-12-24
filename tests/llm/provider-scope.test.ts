import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let llm: LlmModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let modelApi: typeof import("../../packages/model/src/index.ts");

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, llm, mockLlm, modelProvider, modelApi] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
  ]);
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

function provider(id: string) {
  return di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
    providerId: id,
    models: [{ id: `${id}-model`, name: id, provider: id }],
  });
}

describe("llm provider scopes", () => {
  it("lists models from registered provider scopes and streams through the resolved provider", async () => {
    const { root, manager, service } = createRoot();
    try {
      const alpha = manager.createProviderScope("alpha");
      alpha.provide(modelProvider.ModelProvider, provider("alpha"));
      const beta = manager.createProviderScope("beta");
      beta.provide(modelProvider.ModelProvider, provider("beta"));

      expect(service.models.map((model) => `${model.provider}/${model.id}`).sort()).toEqual([
        "alpha/alpha-model",
        "beta/beta-model",
      ]);

      const mock = alpha.get(modelProvider.ModelProvider) as InstanceType<
        MockLlmModule["ScriptedMockLlmProvider"]
      >;
      mock.enqueue({ text: "alpha reply" });
      const response = await service
        .getModelScope("alpha-model")!
        .get(modelApi.ModelService)
        .stream({
          messages: [
            llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }),
          ],
          usageSource: modelApi.UnknownModelUsageSource.create({}),
        })
        .result();
      expect(response.stopReason).toBe("stop");
      expect(llm.extractText(response.message.content)).toBe("alpha reply");
      expect(mock.requests).toHaveLength(1);
      expect(llm.extractText((mock.requests[0]!.request.messages[0] as InstanceType<LlmModule["ContentMessage"]>).content)).toBe("hello");
    } finally {
      root.dispose();
    }
  });

  it("removes an unregistered provider from the model list and rejects its requests", () => {
    const { root, manager, service } = createRoot();
    try {
      const alpha = manager.createProviderScope("alpha");
      alpha.provide(modelProvider.ModelProvider, provider("alpha"));
      expect(service.models).toHaveLength(1);

      alpha.dispose();
      expect(service.models).toEqual([]);
      expect(service.getModelScope("alpha-model")).toBeUndefined();
      expect(() => manager.createProviderScope("alpha")).not.toThrow();
    } finally {
      root.dispose();
    }
  });

  it("generates unique provider ids on the manager and rejects duplicates", () => {
    const { root, manager } = createRoot();
    try {
      const first = manager.createProviderScope();
      const second = manager.createProviderScope();
      expect(first.id).toMatch(/^provider-\d+$/);
      expect(second.id).not.toBe(first.id);
      expect(() => manager.createProviderScope(first.id)).toThrow(
        `provider '${first.id}' already exists`,
      );
      first.dispose();
      expect(manager.providers.has(first.id)).toBe(false);
      expect(manager.providers.has(second.id)).toBe(true);
    } finally {
      root.dispose();
    }
  });
});

import { brand } from "../../packages/brand/src/index.ts";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("retires every provider when the manager service is replaced even if cleanup throws", async () => {
  const harness = await createHarnessModules();
  try {
    const [di, providers] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
    ]);
    const root = di.createRootScope();
    root.provide(providers.ModelProviderManager);
    const previous = root.get(providers.ModelProviderManager);
    const first = previous.createProviderScope(brand("first"));
    const second = previous.createProviderScope(brand("second"));
    first.onDispose(() => { throw new Error("cleanup failed"); });
    try {
      class Replacement extends providers.ModelProviderManager {}
      try { root.provide(providers.ModelProviderManager, Replacement); } catch {}
      expect(first.isDisposed).toBe(true);
      expect(second.isDisposed).toBe(true);
      expect(previous.providers.size).toBe(0);
      const replacement = root.get(providers.ModelProviderManager);
      expect(replacement).not.toBe(previous);
      expect(replacement.createProviderScope(brand("first")).isDisposed).toBe(false);
    } finally {
      try { root.dispose(); } catch {}
    }
  } finally {
    await harness.close();
  }
});

it("removes failed model child scopes and preserves setup errors when cleanup also throws", async () => {
  const harness = await createHarnessModules();
  try {
    const [di, providers, deepseek] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      harness.load<typeof import("../../packages/deepseek-llm/src/index.ts")>("/packages/deepseek-llm/src/index.ts"),
    ]);
    const root = di.createRootScope();
    root.provide(providers.ModelProviderManager);
    let failed: import("../../packages/di/src/index.ts").Scope | undefined;
    let provider: import("../../packages/di/src/index.ts").Scope;
    class BrokenProvider extends deepseek.DeepSeekLlmProvider {
      override setupModel(): void {
        failed = [...provider.children.values()].at(-1)!;
        failed.onDispose(() => { throw new Error("cleanup failed"); });
        throw new Error("setup failed");
      }
    }
    try {
      const manager = root.get(providers.ModelProviderManager);
      provider = manager.createProviderScope(brand("broken"));
      provider.provide(BrokenProvider);
      for (const create of [() => manager.createModelScope(brand("broken/deepseek-flash")), () => manager.getModelScope(brand("broken/deepseek-flash"))]) {
        expect(create).toThrow("setup failed");
        expect(failed?.isDisposed).toBe(true);
        expect(provider.children.size).toBe(0);
      }
    } finally {
      root.dispose();
    }
  } finally {
    await harness.close();
  }
});

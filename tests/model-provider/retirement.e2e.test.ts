import { brand } from "../../packages/brand/src/index.ts";
import { expect, it } from "vite-plus/test";
import * as deepseek from "../../packages/deepseek-llm/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
it("retires every provider when the manager service is replaced even if cleanup throws", async () => {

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
});

it("removes failed model child scopes and preserves setup errors when cleanup also throws", async () => {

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
});

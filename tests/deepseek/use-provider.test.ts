import { describe, expect, it, vi } from "vite-plus/test";
import * as deepseek from "../../packages/deepseek/src/setups.ts";
import * as di from "../../packages/di/src/index.ts";
import * as modelProvider from "../../packages/model-provider/src/index.ts";
import * as reactivity from "reactivity";
type Scope = import("../../packages/di/src/index.ts").Scope;

const fakeFetch = vi.fn<typeof fetch>(async () => {
  throw new Error("network is disabled in this test");
});

function createRoot() {
  const root = di.Scope.createRoot({ id: "root" });
  root.provide(modelProvider.ModelProviderManager);
  return { root, manager: root.get(modelProvider.ModelProviderManager) };
}

describe("useDeepSeekProvider", () => {
  it("disposes the provider scope with the caller's EffectScope", () => {
    const { root, manager } = createRoot();
    let provider: Scope | undefined;
    const caller = root.run(() => {
      const scope = reactivity.effectScope();
      scope.run(() => {
        deepseek.useDeepSeekProvider({ fetch: fakeFetch });
      });
      provider = manager.providers.get("deepseek");
      return scope;
    });
    expect(provider).toBeDefined();
    expect(provider!.isDisposed).toBe(false);

    caller.stop();

    expect(provider!.isDisposed).toBe(true);
    expect(manager.providers.has("deepseek")).toBe(false);
    root.dispose();
  });

  it("keeps exactly one provider when the setup re-runs", async () => {
    const { root, manager } = createRoot();
    const trigger = reactivity.ref(0);
    const created: Scope[] = [];
    root.setup(() => {
      di.trackSetupDependency(() => trigger.value);
      deepseek.useDeepSeekProvider({ fetch: fakeFetch });
      created.push(reactivity.toRaw(manager.providers).get("deepseek")!);
    });
    expect(created).toHaveLength(1);

    trigger.value++;
    await vi.waitFor(() => expect(created).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(created).toHaveLength(2);
    expect(created[0]!.isDisposed).toBe(true);
    expect(created[1]!.isDisposed).toBe(false);
    expect([...manager.providers.keys()]).toEqual(["deepseek"]);
    expect(manager.providers.get("deepseek")).toBe(created[1]);
    root.dispose();
  });

  it("throws outside an EffectScope", () => {
    expect(() => deepseek.useDeepSeekProvider({ fetch: fakeFetch })).toThrow(
      "useDeepSeekProvider() requires an active EffectScope",
    );
  });
});

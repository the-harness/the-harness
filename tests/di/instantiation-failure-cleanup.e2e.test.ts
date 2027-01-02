import { expect, it } from "vite-plus/test";
import { onScopeDispose } from "../../packages/di/node_modules/reactivity/dist/index.js";
import { inject, InstantiationService, Scope } from "../../packages/di/src/index.ts";
import { HookSlot } from "../../packages/hooks/src/index.ts";

it("cleans up resources from failed createInstance calls across direct, injected, and nested constructions", () => {
  const slot = new HookSlot<void, string[]>();
  const contributions = () => slot.run(undefined, () => []).toSorted();
  const order: string[] = [];

  class Inner {
    constructor(label: string) {
      slot.use((_, next) => [`inner:${label}`, ...next()]);
      onScopeDispose(() => order.push(`dispose:inner:${label}`));
    }
  }

  class FailingOuter {
    constructor(label: string, shouldFail: boolean) {
      slot.use((_, next) => [`outer:${label}`, ...next()]);
      onScopeDispose(() => order.push(`dispose:outer:${label}`));
      inject(InstantiationService).createInstance(Inner, label);
      if (shouldFail) {
        throw new Error(`boom:${label}`);
      }
    }
  }

  class FactoryOwner {
    readonly factory = inject(InstantiationService);
  }

  const root = Scope.createRoot();
  try {
    root.provide(FactoryOwner);
    const owner = root.get(FactoryOwner);

    // Direct Scope.createInstance failure + retry
    expect(() => root.createInstance(FailingOuter, "direct", true)).toThrow("boom:direct");
    expect(contributions()).toEqual([]);
    expect(order).toEqual(["dispose:outer:direct", "dispose:inner:direct"]);

    root.createInstance(FailingOuter, "direct-ok", false);
    expect(contributions()).toEqual(["inner:direct-ok", "outer:direct-ok"]);

    // Injected InstantiationService.createInstance failure + retry + service retirement
    expect(() => owner.factory.createInstance(FailingOuter, "injected", true)).toThrow(
      "boom:injected",
    );
    expect(contributions()).toEqual(["inner:direct-ok", "outer:direct-ok"]);

    owner.factory.createInstance(FailingOuter, "injected-ok", false);
    expect(contributions()).toEqual([
      "inner:direct-ok",
      "inner:injected-ok",
      "outer:direct-ok",
      "outer:injected-ok",
    ]);

    // Retiring FactoryOwner cleans up only the successful injected instance
    root.unprovide(FactoryOwner);
    expect(contributions()).toEqual(["inner:direct-ok", "outer:direct-ok"]);
  } finally {
    root.dispose();
  }
  expect(contributions()).toEqual([]);
});

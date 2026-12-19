import { expect, it } from "vite-plus/test";
import type { InstantiationService } from "../../packages/di/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("retires a setup's injected instance factory and its hooks on rebind", async () => {
  const modules = await createHarnessModules();
  try {
    const [di, hooks] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/hooks/src/index.ts")>("/packages/hooks/src/index.ts"),
    ]);
    const root = di.Scope.createRoot();
    const slot = new hooks.HookSlot<void, string[]>();
    const contributions = () => slot.run(undefined, () => []).toSorted();

    class Setting {
      constructor(readonly label: string) {}
    }

    class Listener {
      constructor(label: string) {
        slot.use((_, next) => [label, ...next()]);
      }
    }

    try {
      const structural = root.get(di.InstantiationService);
      const factories: InstantiationService[] = [];
      root.provide(di.createDescriptor(Setting, "old setup"));
      root.setup(() => {
        const label = di.inject(Setting).label;
        if (label === "old setup") root.createInstance(Listener, "structural");
        const factory = di.inject(di.InstantiationService);
        factories.push(factory);
        factory.createInstance(Listener, label);
      });
      expect(contributions()).toEqual(["old setup", "structural"]);

      root.provide(di.createDescriptor(Setting, "new setup"));
      expect(contributions()).toEqual(["new setup", "structural"]);
      expect(factories[0]).not.toBe(factories[1]);
      expect(() => factories[0]!.createInstance(Listener, "retired factory")).toThrow(
        "disposed service",
      );
      factories[1]!.createInstance(Listener, "current factory");
      expect(factories).toHaveLength(2);
      expect(root.get(di.InstantiationService)).toBe(structural);
      expect(contributions()).toEqual(["current factory", "new setup", "structural"]);
    } finally {
      root.dispose();
    }
    expect(contributions()).toEqual([]);
  } finally {
    await modules.close();
  }
});

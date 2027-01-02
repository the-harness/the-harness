import { describe, expect, it } from "vite-plus/test";
import * as di from "../../packages/di/src/index.ts";
import * as modelProvider from "../../packages/model-provider/src/index.ts";
describe("ModelProviderManager.create inside a setup", () => {
  it("does not re-run the setup when other providers are added or removed", () => {
    const root = di.Scope.createRoot({ id: "root" });
    root.provide(modelProvider.ModelProviderManager);
    const manager = root.get(modelProvider.ModelProviderManager);
    let runs = 0;
    root.setup(() => {
      runs++;
      di.inject(modelProvider.ModelProviderManager).createProviderScope("a");
    });
    const first = manager.providers.get("a");

    manager.createProviderScope("b").dispose();

    expect(runs).toBe(1);
    expect(manager.providers.get("a")).toBe(first);
    expect(() => root.dispose()).not.toThrow();
  });
});

import { describe, expect, it } from "vite-plus/test";
import type { AuthResult } from "../../packages/auth/src/index.ts";
import * as auth from "../../packages/auth/src/index.ts";
import * as deepseek from "../../packages/deepseek/src/setups.ts";
import * as di from "../../packages/di/src/index.ts";
import * as modelProvider from "../../packages/model-provider/src/index.ts";
describe("useDeepSeekProvider failure", () => {
  it("releases the provider id when constructing its services throws, so a retry succeeds", () => {
    const root = di.Scope.createRoot({ id: "root" });
    root.provide(modelProvider.ModelProviderManager);
    const manager = root.get(modelProvider.ModelProviderManager);
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ object: "list", data: [] }), {
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    let failAuth = true;
    class FlakyAuthService extends auth.AuthService {
      constructor() {
        super();
        if (failAuth) throw new Error("auth unavailable");
      }
      override authorize(): AuthResult {
        return { headers: {} };
      }
    }
    const setup = () =>
      root.setup(() => {
        deepseek.useDeepSeekProvider({ auth: FlakyAuthService, fetch: fakeFetch });
      });

    expect(setup).toThrow("auth unavailable");
    expect(manager.providers.has("deepseek")).toBe(false);

    failAuth = false;
    setup();

    expect([...manager.providers.keys()]).toEqual(["deepseek"]);
    const provider = manager.providers.get("deepseek")!;
    expect(provider.isDisposed).toBe(false);
    expect([...root.children.values()].filter((child) => !child.isDisposed)).toEqual([provider]);
    root.dispose();
  });
});

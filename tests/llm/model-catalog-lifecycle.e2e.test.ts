import { expect, it } from "vite-plus/test";
import * as auth from "../../packages/auth/src/index.ts";
import * as deepseek from "../../packages/deepseek/src/setups.ts";
import * as di from "../../packages/di/src/index.ts";
import * as catalogApi from "../../packages/model-catalog/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as openai from "../../packages/openai-model-catalog/src/index.ts";

it("serializes background catalog refresh and aborts it when the provider is removed", async () => {
  const root = di.Scope.createRoot();
    const requests: { signal: AbortSignal; resolve(response: Response): void }[] = [];
    try {
      root.provideAll([providers.ModelProviderManager]);
      root.setup(() => deepseek.useDeepSeekProvider({
        apiKey: "",
        catalogRefreshIntervalMs: 10,
        fetch: async (_input, init) => new Promise<Response>((resolve) => {
          requests.push({ signal: init!.signal!, resolve });
        }),
      }));
      const providerScope = root.get(providers.ModelProviderManager).providers.get("deepseek")!;
      const catalog = providerScope.get(catalogApi.ModelCatalogService);
      const provider = providerScope.get(providers.ModelProvider);
      await expect.poll(() => requests.length).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(requests).toHaveLength(1);
      requests[0]!.resolve(Response.json({ data: [{ id: "deepseek-flash" }] }));
      await expect.poll(() => requests.length).toBe(2);
      expect(root.get(providers.ModelProviderManager).models.map((model) => model.id)).toEqual(["deepseek/deepseek-flash"]);
      expect(providerScope.get(providers.ModelProvider)).toBe(provider);
      providerScope.unprovide(providers.ModelProvider);
      expect(requests[1]!.signal.aborted).toBe(false);
      requests[1]!.resolve(Response.json({ data: [{ id: "deepseek-v4-pro" }] }));
      await expect.poll(() => requests.length).toBe(3);
      expect(catalog.models).toEqual([{ id: "deepseek-v4-pro" }]);
      expect(root.get(providers.ModelProviderManager).models).toEqual([]);
      providerScope.dispose();
      expect(requests[2]!.signal.aborted).toBe(true);
      requests[2]!.resolve(Response.json({ data: [{ id: "deepseek-stale" }] }));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(requests).toHaveLength(3);
      expect(catalog.models).toEqual([{ id: "deepseek-v4-pro" }]);
      expect(root.get(providers.ModelProviderManager).models).toEqual([]);
    } finally {
      root.dispose();
      for (const request of requests) request.resolve(Response.json({ data: [] }));
    }
});

it("rebinds catalog discovery through DI when the authorization service changes", async () => {
  const root = di.Scope.createRoot();
    const requests: {
      authorization: string | null;
      signal: AbortSignal;
      resolve(response: Response): void;
    }[] = [];
    try {
      root.provideAll([providers.ModelProviderManager]);
      root.setup(() => deepseek.useDeepSeekProvider({
        apiKey: "first-key",
        catalogRefreshIntervalMs: 0,
        fetch: async (_input, init) => new Promise<Response>((resolve) => {
          requests.push({
            authorization: new Headers(init?.headers).get("Authorization"),
            signal: init!.signal!,
            resolve,
          });
        }),
      }));
      const providerScope = root.get(providers.ModelProviderManager).providers.get("deepseek")!;
      const firstCatalog = providerScope.get(catalogApi.ModelCatalogService);
      expect(firstCatalog).toBeInstanceOf(openai.OpenAIModelCatalogService);
      await expect.poll(() => requests.length).toBe(1);
      expect(requests[0]!.authorization).toBe("Bearer first-key");

      providerScope.provide(di.createDescriptor(auth.ApiKeyAuthService, { apiKey: "second-key" }));
      const nextCatalog = providerScope.get(catalogApi.ModelCatalogService);
      expect(nextCatalog).toBeInstanceOf(openai.OpenAIModelCatalogService);
      expect(nextCatalog).not.toBe(firstCatalog);
      expect(requests[0]!.signal.aborted).toBe(true);
      await expect.poll(() => requests.length).toBe(2);
      expect(requests[1]!.authorization).toBe("Bearer second-key");
      requests[1]!.resolve(Response.json({ data: [{ id: "deepseek-v4-pro" }] }));
      await expect.poll(() => nextCatalog.models).toEqual([{ id: "deepseek-v4-pro" }]);
      requests[0]!.resolve(Response.json({ data: [{ id: "deepseek-flash" }] }));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(firstCatalog.models).toBeUndefined();
      expect(nextCatalog.models).toEqual([{ id: "deepseek-v4-pro" }]);
      expect(root.get(providers.ModelProviderManager).models.map((model) => model.id)).toEqual(["deepseek/deepseek-v4-pro"]);
      expect(requests).toHaveLength(2);
    } finally {
      root.dispose();
      for (const request of requests) request.resolve(Response.json({ data: [] }));
    }
});

import { createServer } from "node:http";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("loads model catalogs without an inference provider or an implicit discovery query", async () => {
  const modules = await createHarnessModules();
  const openAIModels = [
    { id: "plain-model", object: "model", created: 123, owned_by: "fixture", shutdown_date: null },
  ];
  let listing: unknown = { object: "list", data: openAIModels };
  const nativeModels = [
    { name: "native-model", custom: { values: [0, false, null] } },
    { model: { id: "nested-model" }, metadata: { enabled: true } },
    "model-name-as-string",
  ];
  const requests: { url: string; authorization?: string; accept?: string }[] = [];
  let disposeScope: (() => void) | undefined;
  const server = createServer((request, response) => {
    requests.push({
      url: request.url!,
      authorization: request.headers.authorization,
      accept: request.headers.accept,
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(request.url === "/native-catalog"
      ? { items: nativeModels }
      : listing));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const catalog = await modules.load<typeof import("../../packages/model-catalog/src/index.ts")>(
      "/packages/model-catalog/src/index.ts",
    );
    const openai = await modules.load<typeof import("../../packages/openai-model-catalog/src/index.ts")>(
      "/packages/openai-model-catalog/src/index.ts",
    );
    const { port } = server.address() as { port: number };
    const origin = `http://127.0.0.1:${port}`;
    const [di, auth] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/auth/src/index.ts")>("/packages/auth/src/index.ts"),
    ]);
    const scope = di.Scope.createRoot();
    disposeScope = () => scope.dispose();
    scope.provideAll([
      di.createDescriptor(auth.ApiKeyAuthService, { apiKey: "sk-fixture" }),
      di.createDescriptor(openai.OpenAIModelCatalogService, {
        url: `${origin}/gateway/v1/models?route=fixture`,
        headers: { authorization: "Bearer stale-fixture" },
      }),
    ]);
    const standard = scope.get(catalog.ModelCatalogService);
    expect(standard).toBeInstanceOf(openai.OpenAIModelCatalogService);
    expect(await standard.refresh()).toEqual(openAIModels);
    expect(standard.models).toEqual(openAIModels);
    expect(requests).toEqual([{
      url: "/gateway/v1/models?route=fixture",
      authorization: "Bearer sk-fixture",
      accept: "application/json",
    }]);

    class NativeModelCatalogService extends catalog.ModelCatalogService {
      protected override async load(signal?: AbortSignal): Promise<readonly unknown[]> {
        const response = await fetch(`${origin}/native-catalog`, { signal });
        const body = await response.json() as { items: readonly unknown[] };
        return body.items;
      }
    }
    const nativeScope = scope.createChild();
    nativeScope.provide(NativeModelCatalogService);
    const native = nativeScope.get(catalog.ModelCatalogService);
    const snapshot = await native.refresh();
    expect(snapshot).toEqual(nativeModels);
    expect(native.models).toBe(snapshot);
    expect(snapshot[0]).not.toHaveProperty("id");
    expect(snapshot[1]).not.toHaveProperty("id");
    expect(requests.map((request) => request.url)).toEqual([
      "/gateway/v1/models?route=fixture", "/native-catalog",
    ]);
    for (const data of [[{ id: 42 }], ...nativeModels.map((model) => [model]), [...openAIModels, ...openAIModels]]) {
      listing = { data };
      await expect(standard.refresh()).rejects.toThrow("Model catalog");
      expect(standard.models).toEqual(openAIModels);
    }
    listing = { data: [] };
    expect(await standard.refresh()).toEqual([]);
    expect(standard.models).toEqual([]);
  } finally {
    disposeScope?.();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await modules.close();
  }
});

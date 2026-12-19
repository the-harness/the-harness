import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let di: typeof import("../../packages/di/src/index.ts");
let auth: typeof import("../../packages/auth/src/index.ts");
let files: typeof import("../../packages/files/src/index.ts");
let deepseek: typeof import("../../packages/deepseek-files/src/index.ts");

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, auth, files, deepseek] = await Promise.all([
    harness.load<typeof di>("/packages/di/src/index.ts"),
    harness.load<typeof auth>("/packages/auth/src/index.ts"),
    harness.load<typeof files>("/packages/files/src/index.ts"),
    harness.load<typeof deepseek>("/packages/deepseek-files/src/index.ts"),
  ]);
});
afterAll(async () => { await harness.close(); });

const upload = { data: new Uint8Array([1]), filename: "notes.txt", mimeType: "text/plain" };
const ready = () => Response.json({ id: "file-1", status: "ready" });

for (const owner of ["caller", "service"] as const) {
  it(`API key supplier receives context and settles on ${owner} cancellation`, async () => {
    const scope = di.createRootScope();
    const pending = Promise.withResolvers<string>();
    const started = Promise.withResolvers<import("../../packages/auth/src/index.ts").AuthContext>();
    const service = scope.run(() => new auth.ApiKeyAuthService({
      apiKey: (ctx) => { started.resolve(ctx); return pending.promise; },
    }));
    const caller = new AbortController();
    const result = service.authorize({ url: "https://example.com", method: "POST", signal: caller.signal });
    const ctx = await started.promise;
    expect(ctx.url).toBe("https://example.com");
    expect(ctx.method).toBe("POST");
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    if (owner === "caller") caller.abort(); else scope.dispose();
    await rejected;
    expect(ctx.signal?.aborted).toBe(true);
    pending.resolve("late-key");
    scope.dispose();
  });
}

for (const provider of ["http", "deepseek"] as const) {
  for (const operation of ["upload", "get", "delete"] as const) {
    for (const stage of ["auth", "fetch", "body"] as const) {
      if (stage === "body" && operation === "delete") continue;
      for (const owner of ["caller", "service"] as const) {
        it(`${provider} ${operation} stops during noncooperative ${stage} on ${owner} cancellation`, async () => {
          const scope = di.createRootScope();
          const entered = Promise.withResolvers<void>();
          const delayedAuth = Promise.withResolvers<import("../../packages/auth/src/index.ts").AuthResult>();
          const delayedFetch = Promise.withResolvers<Response>();
          const delayedBody = Promise.withResolvers<unknown>();
          let calls = 0;
          class DeferredAuth extends auth.AuthService {
            override authorize() {
              if (stage === "auth") { entered.resolve(); return delayedAuth.promise; }
              return { headers: {} };
            }
          }
          scope.provideAll([[auth.AuthService, di.createDescriptor(DeferredAuth)]]);
          const fetchFn: typeof fetch = async () => {
            calls++;
            if (stage === "fetch") { entered.resolve(); return delayedFetch.promise; }
            const response = ready();
            if (stage === "body") response.json = () => { entered.resolve(); return delayedBody.promise; };
            return response;
          };
          const service = scope.run(() => provider === "http"
            ? new files.HttpFileService({ url: "https://example.com/files", fetch: fetchFn })
            : new deepseek.DeepSeekFileService({ fetch: fetchFn }));
          const caller = new AbortController();
          const result = operation === "upload" ? service.upload({ ...upload, signal: caller.signal })
            : operation === "get" ? service.get("file-1", caller.signal) : service.delete("file-1", caller.signal);
          await entered.promise;
          const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
          if (owner === "caller") caller.abort(); else scope.dispose();
          await rejected;
          delayedAuth.resolve({ headers: {} });
          delayedFetch.resolve(ready());
          delayedBody.resolve({ id: "late-file" });
          await new Promise((resolve) => setTimeout(resolve, 0));
          expect(calls).toBe(stage === "auth" ? 0 : 1);
          scope.dispose();
        });
      }
    }
  }
}

it("DeepSeek identical uploads have independent cancellation and never cache canceled completions", async () => {
  const scope = di.createRootScope();
  const requests: Array<ReturnType<typeof Promise.withResolvers<Response>>> = [];
  const service = scope.run(() => new deepseek.DeepSeekFileService({
    fetch: async () => {
      const pending = Promise.withResolvers<Response>();
      requests.push(pending);
      return pending.promise;
    },
  }));
  const caller = new AbortController();
  const first = service.upload({ ...upload, signal: caller.signal });
  const second = service.upload(upload);
  while (requests.length < 2) await new Promise((resolve) => setTimeout(resolve, 0));
  const rejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
  caller.abort();
  await rejected;
  requests[1]!.resolve(Response.json({ id: "live-file" }));
  expect((await second).fileId).toBe("live-file");
  requests[0]!.resolve(Response.json({ id: "canceled-file" }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect((await service.upload(upload)).fileId).toBe("live-file");
  expect(requests).toHaveLength(2);
  scope.dispose();
});

it("retiring a provider child scope aborts its file upload and permits a replacement upload", async () => {
  const root = di.createRootScope();
  const retired = root.createChild();
  const entered = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  const oldService = retired.run(() => new deepseek.DeepSeekFileService({
    fetch: async (_url, init) => {
      signal = init?.signal;
      entered.resolve();
      return pending.promise;
    },
  }));
  await retired.ready();
  const result = oldService.upload(upload);
  await entered.promise;
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  retired.dispose();
  await rejected;
  expect(signal?.aborted).toBe(true);
  pending.resolve(Response.json({ id: "retired-file" }));
  const replacement = root.createChild();
  const service = replacement.run(() => new deepseek.DeepSeekFileService({
    fetch: async () => Response.json({ id: "replacement-file" }),
  }));
  await replacement.ready();
  expect((await service.upload(upload)).fileId).toBe("replacement-file");
  await expect(oldService.upload(upload)).rejects.toMatchObject({ name: "AbortError" });
  root.dispose();
});

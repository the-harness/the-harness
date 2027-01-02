import { setImmediate } from "node:timers/promises";
import { expect, it } from "vite-plus/test";
import { createHttpFixtureServer } from "../helpers/test-lifecycle.ts";
import * as deepseek from "../../packages/deepseek/src/index.ts";
import * as deepseekSetups from "../../packages/deepseek/src/setups.ts";
import * as di from "../../packages/di/src/index.ts";
import * as files from "../../packages/files/src/index.ts";
import * as provider from "../../packages/model-provider/src/index.ts";
it("shares DeepSeek uploads only within the same effective expiry policy", async () => {
  const received: Array<{ readonly seconds: number; readonly data: string }> = [];
  const createdAt = new Date().toISOString();
  const firstReceived = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const { url } = await createHttpFixtureServer(async (request, response) => {
    try {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/anthropic/v1/files");
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const form = await new Response(Buffer.concat(chunks), {
        headers: { "content-type": request.headers["content-type"]! },
      }).formData();
      expect(form.get("expires_after[anchor]")).toBe("created_at");
      const file = form.get("file") as File;
      const index = received.push({
        seconds: Number(form.get("expires_after[seconds]")),
        data: await file.text(),
      });
      if (index === 1) {
        firstReceived.resolve();
        await releaseFirst.promise;
      }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ id: `file-${index}`, created_at: createdAt }));
    } catch (error) {
      firstReceived.reject(error);
      response.writeHead(500).end(String(error));
    }
  });

  const scope = di.Scope.createRoot();
  try {
    scope.provide(provider.ModelProviderManager);
    scope.run(() =>
      deepseekSetups.useDeepSeekProvider({
        catalogRefreshIntervalMs: false,
        baseUrl: url,
        apiKey: "loopback-key",
      }),
    );
    const service = scope.get(provider.ModelProviderManager).providers.get("deepseek")!.get(files.FileService);
    const data = "same attachment";
    const upload = {
      data: new TextEncoder().encode(data),
      filename: "attachment.txt",
      mimeType: "text/plain",
    };
    const defaultExpiry = deepseek.DEEPSEEK_DEFAULT_FILE_EXPIRY_SECONDS;
    const shortExpiry = 7_200;
    const first = service.upload(upload);
    await Promise.race([firstReceived.promise, first]);
    const sameDefault = service.upload({ ...upload, expiresInSeconds: defaultExpiry });
    const shorter = service.upload({ ...upload, expiresInSeconds: shortExpiry });
    const sameShorter = service.upload({ ...upload, expiresInSeconds: shortExpiry });
    await setImmediate();
    releaseFirst.resolve();

    const [long, duplicateLong, short, duplicateShort] = await Promise.all([
      first,
      sameDefault,
      shorter,
      sameShorter,
    ]);
    expect(long.fileId).not.toBe(short.fileId);
    expect(duplicateLong).toBe(long);
    expect(duplicateShort).toBe(short);
    expect(long.expiresAt).toBe(Date.parse(createdAt) + defaultExpiry * 1_000);
    expect(short.expiresAt).toBe(Date.parse(createdAt) + shortExpiry * 1_000);
    await expect(service.upload({ ...upload, expiresInSeconds: shortExpiry })).resolves.toBe(short);
    await expect(service.upload({ ...upload, expiresInSeconds: defaultExpiry })).resolves.toBe(long);
    expect(received).toEqual([
      { seconds: defaultExpiry, data },
      { seconds: shortExpiry, data },
    ]);
  } finally {
    releaseFirst.resolve();
    scope.dispose();
  }
});

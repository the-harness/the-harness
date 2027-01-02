import { expect, it } from "vite-plus/test";
import { createHttpFixtureServer } from "../helpers/test-lifecycle.ts";
import * as auth from "../../packages/auth/src/index.ts";
import * as deepseek from "../../packages/deepseek-files/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
it("uses the same file bytes for a DeepSeek upload, quota retry and cache key", async () => {

  const firstUpload = Promise.withResolvers<void>();
  const rejectFirstUpload = Promise.withResolvers<void>();
  const uploads: string[] = [];
  const { url } = await createHttpFixtureServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/v1/files?limit=100") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ data: [] }));
      return;
    }
    if (request.method !== "POST" || request.url !== "/v1/files") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const form = await new Response(Buffer.concat(chunks), {
      headers: { "content-type": request.headers["content-type"]! },
    }).formData();
    const file = form.get("file");
    uploads.push(file instanceof File ? await file.text() : "");
    if (uploads.length === 1) {
      firstUpload.resolve();
      await rejectFirstUpload.promise;
      response.writeHead(429).end("file quota exceeded");
    } else {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ id: `file-${uploads.length}`, mime_type: "text/plain" }));
    }
  });
  const owner = di.Scope.createRoot();
  try {
    owner.provideAll([auth.NoAuthService]);
    const service = owner.run(
      () =>
        new deepseek.DeepSeekFileService({
          baseUrl: `${url}/v1`,
        }),
    );
    const original = "original bytes";
    const data = Buffer.from(original);
    const request = { filename: "notes.txt", mimeType: "text/plain", data };
    const uploaded = service.upload(request);
    await Promise.race([firstUpload.promise, uploaded]);
    data.set(Buffer.from("modified bytes"));
    rejectFirstUpload.resolve();

    const handle = await uploaded;
    const reused = await service.upload({ ...request, data: Buffer.from(original) });
    expect({ uploads, fileId: handle.fileId, reusedId: reused.fileId }).toEqual({
      uploads: [original, original],
      fileId: "file-2",
      reusedId: "file-2",
    });
  } finally {
    rejectFirstUpload.resolve();
    owner.dispose();
  }
}, 15_000);

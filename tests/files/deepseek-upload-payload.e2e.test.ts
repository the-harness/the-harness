import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("uses the same file bytes for a DeepSeek upload, quota retry and cache key", async () => {
  const modules = await createHarnessModules();
  try {
    const [auth, deepseek, di] = await Promise.all([
      modules.load<typeof import("../../packages/auth/src/index.ts")>("/packages/auth/src/index.ts"),
      modules.load<typeof import("../../packages/deepseek-files/src/index.ts")>(
        "/packages/deepseek-files/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    ]);
    const firstUpload = Promise.withResolvers<void>();
    const rejectFirstUpload = Promise.withResolvers<void>();
    const uploads: string[] = [];
    const server = createServer(async (request, response) => {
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
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      owner.provideAll([auth.NoAuthService]);
      const service = owner.run(
        () =>
          new deepseek.DeepSeekFileService({
            baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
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
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    }
  } finally {
    await modules.close();
  }
}, 15_000);

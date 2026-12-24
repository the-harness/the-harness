import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vite-plus/test";
import type { UploadedImageMeta } from "../../packages/image-storage/src/contract.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("returns an upload ID only after the attachment write commits", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  const directory = mkdtempSync(join(tmpdir(), "harness-image-upload-"));
  const path = join(directory, "harness.db");
  vi.stubEnv("HARNESS_DATA_DIR", directory);
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, transport, sqlite, variants] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
      modules.load<typeof import("../../packages/variants/src/index.ts")>("/packages/variants/src/index.ts"),
    ]);
    const runtime = web.createServerScope();
    const database = runtime.get(sqlite.SqliteService);
    const calls = serverCalls(runtime.get(transport.ServerTransport), ownerMeta);
    const failure = "fixture rejects attachment insert";
    try {
      const png = { data: Uint8Array.fromBase64("iVBORw0KGgoBAg=="), mimeType: "image/png" };
      const gif = { data: Uint8Array.fromBase64("R0lGODlhAw=="), mimeType: "image/gif" };
      const stored = (await calls.handleCall("images.upload", [], variants.serializeValue(png))) as UploadedImageMeta;
      const disk = new DatabaseSync(path);
      try {
        const storedIds = () => disk.prepare("SELECT id FROM attachments").all().map(({ id }) => id);
        expect(storedIds()).toEqual([stored.id]);
        disk.exec(`
          CREATE TRIGGER reject_attachment BEFORE INSERT ON attachments
          BEGIN
            SELECT RAISE(ABORT, 'fixture rejects attachment insert');
          END
        `);

        await expect(calls.handleCall("images.upload", [], variants.serializeValue(gif))).rejects.toThrow(failure);
        expect(storedIds()).toEqual([stored.id]);
        await expect(calls.handleCall("images.read", [], { id: stored.id })).resolves.toEqual(variants.serializeValue(png));
      } finally {
        disk.close();
      }
    } finally {
      try {
        await database.close();
      } catch (error) {
        expect(error).toMatchObject({ message: failure });
      } finally {
        runtime.dispose();
      }
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

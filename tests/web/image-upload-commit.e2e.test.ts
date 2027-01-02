import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import type { UploadedImageMeta } from "../../packages/image-storage/src/contract.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as variants from "../../packages/variants/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("returns an upload ID only after the attachment write commits", async () => {
  const directory = mkdtempSync(join(tmpdir(), "harness-image-upload-"));
  const path = join(directory, "harness.db");
  stubServerEnv({ HARNESS_DATA_DIR: directory });
  try {
    const runtime = web.createServerScope();
    const database = runtime.get(sqlite.SqliteService);
    const calls = serverCalls(runtime.get(transport.ServerTransport), ownerMeta());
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
    rmSync(directory, { recursive: true, force: true });
  }
});

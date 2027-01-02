import { brand } from "@harness/brand";
import type { MessageId } from "../../packages/llm/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import * as web from "../../apps/web/src/server/scope.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as linkedTreeMod from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as forkMod from "../../packages/session-fork/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as storageMod from "../../packages/session-storage/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
it("cleans session branch, tree nodes, digest, and storage when a session is removed", async () => {
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {

    const root = web.createServerScope();
    await root.ready();
    const database = root.get(sqlite.SqliteService);
    try {
      const manager = root.get(sessions.SessionManager);
      const sourceId = await manager.create();
      const sourceScope = manager.sessions.get(sourceId)!.scope;
      await sourceScope.ready();
      const context = sourceScope.get(contextMod.Context);
      const user = (id: string) =>
        llm.UserMessage.create({
          id: brand<MessageId>(id),
          content: [llm.TextBlock.create({ text: id })],
        });
      context.commit([user("one"), user("two")]);

      const storage = root.get(storageMod.SessionStorageHost);
      const entry = storage.use("test:key", z.string());
      entry.set(sourceId, "source-draft");

      const forkId = await sourceScope.get(forkMod.SessionForkService).fork();
      expect(manager.sessions.get(forkId)?.parentId).toBe(sourceId);
      expect(await entry.get(forkId)).toBeUndefined();
      expect(await entry.get(sourceId)).toBe("source-draft");
      entry.set(forkId, "fork-draft");

      const branches = await database.read<{ id: string }>("SELECT id FROM tree_branches");
      expect(branches.map((branch) => branch.id).sort()).toEqual(
        [`session:${sourceId}`, `session:${forkId}`].sort(),
      );
      expect((await database.read("SELECT id FROM tree_nodes")).length).toBeGreaterThan(0);

      await manager.remove(sourceId);
      await database.flush();
      await expect(root.get(linkedTreeMod.LinkedTree).open(`session:${forkId}`)).resolves.toBeUndefined();

      expect(await database.read("SELECT id FROM session_catalog")).toEqual([]);
      expect(await database.read("SELECT id FROM session_digests")).toEqual([]);
      expect(await database.read("SELECT session_id FROM session_storage")).toEqual([]);
      expect(await database.read("SELECT id FROM tree_branches")).toEqual([]);
      expect(await database.read("SELECT id FROM tree_nodes")).toEqual([]);
      expect(await root.get(linkedTreeMod.LinkedTree).open(`session:${sourceId}`)).toBeUndefined();
      expect(await root.get(linkedTreeMod.LinkedTree).open(`session:${forkId}`)).toBeUndefined();
    } finally {
      await database.close().catch(() => {});
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it("leaves no branch, digest, or catalog row when the forked session setup fails", async () => {
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {

    const root = web.createServerScope();
    await root.ready();
    const database = root.get(sqlite.SqliteService);
    try {
      const manager = root.get(sessions.SessionManager);
      const sourceId = await manager.create();
      const sourceScope = manager.sessions.get(sourceId)!.scope;
      await sourceScope.ready();
      const context = sourceScope.get(contextMod.Context);
      context.commit([
        llm.UserMessage.create({
          id: brand<MessageId>("source-one"),
          content: [llm.TextBlock.create({ text: "one" })],
        }),
      ]);
      const sourceNodes = await database.read<{ id: string }>("SELECT id FROM tree_nodes");
      const sourceBranches = await database.read<{ id: string }>("SELECT id FROM tree_branches");

      class FailingInit {
        constructor() {
          di.onServiceInit(async () => {
            throw new Error("fork setup failed");
          });
        }
      }
      root.run(() => {
        manager.hooks.setup.use(({ id }, next) => {
          di.useSetup(() => {
            if (manager.sessions.get(id)?.parentId === sourceId) {
              di.useServices([FailingInit]);
              di.inject(FailingInit);
            }
          });
          next();
        });
      });

      await expect(sourceScope.get(forkMod.SessionForkService).fork()).rejects.toThrow(
        "fork setup failed",
      );
      await database.flush();

      expect(manager.sessions.size).toBe(1);
      expect((await database.read<{ id: string }>("SELECT id FROM session_catalog")).map((r) => r.id)).toEqual([
        sourceId,
      ]);
      expect(
        (
          await database.read<{ id: string }>("SELECT id FROM session_digests WHERE id != ?", sourceId)
        ).map((r) => r.id),
      ).toEqual([]);
      expect(
        (await database.read<{ id: string }>("SELECT id FROM tree_branches")).map((r) => r.id),
      ).toEqual(sourceBranches.map((r) => r.id));
      expect(
        (await database.read<{ id: string }>("SELECT id FROM tree_nodes")).map((r) => r.id).sort(),
      ).toEqual(sourceNodes.map((r) => r.id).sort());
    } finally {
      await database.close().catch(() => {});
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

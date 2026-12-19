import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import type { FieldKey } from "../../packages/variants/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

const sid = (id: string) => brand<SessionId>(id);

type DiModule = typeof import("../../packages/di/src/index.ts");
type SessionDigestModule = typeof import("../../packages/session-digest/src/index.ts");
type SessionDigestNodeModule = typeof import("../../packages/session-digest/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let digestModule: SessionDigestModule;
let digestNodeModule: SessionDigestNodeModule;
let sqlite: SqliteModule;
let noteField: FieldKey<InstanceType<SessionDigestModule["SessionDigest"]>, string>;
let tempDir: string;

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, digestModule, digestNodeModule, sqlite] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<SessionDigestModule>("/packages/session-digest/src/index.ts"),
    harness.load<SessionDigestNodeModule>("/packages/session-digest/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
  ]);
  noteField = digestModule.SessionDigest.defineField(
    "test:session-digest:note",
    z.string(),
  );
  tempDir = mkdtempSync(join(tmpdir(), "harness-session-digest-"));
});

afterAll(async () => {
  rmSync(tempDir, { recursive: true, force: true });
  await harness.close();
});

async function openStore(path: string, options: { errors?: unknown[] } = {}) {
  const scope = di.Scope.createRoot();
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path }),
    di.createDescriptor(digestNodeModule.SessionDigestStore, {
      onError: (error: unknown) => options.errors?.push(error),
    }),
  ]);
  const sqliteService = scope.get(sqlite.SqliteService);
  const store = scope.get(digestNodeModule.SessionDigestStore);
  await scope.ready();
  return {
    scope,
    store,
    async close() {
      await store.flush();
      await sqliteService.close();
      scope.dispose();
    },
  };
}

describe("session digest", () => {
  it("keeps per-session fields isolated and supports delete", async () => {
    const opened = await openStore(join(tempDir, "isolated.db"));
    try {
      const first = opened.store.get(sid("session-a"));
      const second = opened.store.get(sid("session-b"));

      expect(first).not.toBe(second);
      expect(first.has(noteField)).toBe(false);
      first.set(noteField, "alpha");
      expect(first.get(noteField)).toBe("alpha");
      expect(second.get(noteField)).toBeUndefined();
      expect(first.delete(noteField)).toBe(true);
      expect(first.delete(noteField)).toBe(false);
      expect(opened.store.digests.get(sid("session-a"))).toBe(first);
    } finally {
      await opened.close();
    }
  });

  it("keeps digest membership synchronized through store-owned changes", async () => {
    const [status, statusNode] = await Promise.all([
      harness.load<typeof import("../../packages/session-status/src/types.ts")>(
        "/packages/session-status/src/types.ts",
      ),
      harness.load<typeof import("../../packages/session-status/src/index.ts")>(
        "/packages/session-status/src/index.ts",
      ),
    ]);
    const path = join(tempDir, "membership.db");
    const opened = await openStore(path);
    try {
      opened.scope.provide(statusNode.SessionStatusHostService);
      const { active } = opened.scope.get(statusNode.SessionStatusHostService);
      const kept = opened.store.get(sid("kept"));
      const completed = status.CompletedSessionStatus.create();
      kept.set(status.sessionStatusField, completed);
      expect(active.items.get(sid("kept"))).toBe(completed);

      const view = opened.store.digests as Map<SessionId, typeof kept>;
      view.set(sid("untracked"), kept);
      expect(view.delete(sid("kept"))).toBe(false);
      view.clear();
      expect([...view.keys()]).toEqual(["kept"]);
      expect([...active.items.keys()]).toEqual(["kept"]);

      expect(view.get(sid("kept"))).toBe(kept);
      const failed = status.FailedSessionStatus.create({ message: "updated from the view" });
      view.get(sid("kept"))!.set(status.sessionStatusField, failed);
      expect(active.items.get(sid("kept"))).toBe(failed);

      opened.store.get(sid("removed")).set(status.sessionStatusField, completed);
      expect(active.items.get(sid("removed"))).toBe(completed);
      await opened.store.flush();
      expect(opened.store.delete(sid("removed"))).toBe(true);
      expect(view.has(sid("removed"))).toBe(false);
      expect(active.items.has(sid("removed"))).toBe(false);
    } finally {
      await opened.close();
    }

    const reopened = await openStore(path);
    try {
      expect([...reopened.store.digests.keys()]).toEqual(["kept"]);
      expect(reopened.store.digests.get(sid("kept"))?.get(status.sessionStatusField)).toMatchObject({
        message: "updated from the view",
      });
    } finally {
      await reopened.close();
    }
  });

  it("persists edits after the session that opened the digest is disposed", async () => {
    const path = join(tempDir, "session-lifetime.db");
    const writer = await openStore(path);
    try {
      const session = writer.scope.createChild();
      session.provide(di.createDescriptor(digestNodeModule.SessionDigestService, { id: sid("a") }));
      await session.ready();
      session.get(digestNodeModule.SessionDigestService).set(noteField, "first");
      session.dispose();
      writer.store.get(sid("a")).set(noteField, "later");
    } finally {
      await writer.close();
    }

    const reader = await openStore(path);
    try {
      expect(reader.store.digests.get(sid("a"))?.get(noteField)).toBe("later");
    } finally {
      await reader.close();
    }
  });

  it("restores digests initialized or recreated by synchronous membership observers", async () => {
    const { watchSyncEffect } = await harness.load<typeof import("reactivity")>(
      "/packages/llm/node_modules/reactivity/dist/index.js",
    );
    const path = join(tempDir, "membership-observers.db");
    const writer = await openStore(path);
    try {
      const old = writer.store.get(sid("replaced")).set(noteField, "old");
      writer.scope.run(() =>
        watchSyncEffect(() => {
          writer.store.digests.get(sid("added"))?.set(noteField, "initialized");
          if (!writer.store.digests.has(sid("replaced"))) {
            writer.store.get(sid("replaced")).set(noteField, "new");
          }
        }),
      );
      writer.store.get(sid("added"));
      expect(writer.store.delete(sid("replaced"))).toBe(true);
      old.set(noteField, "stale");
    } finally {
      await writer.close();
    }

    const reader = await openStore(path);
    try {
      expect(reader.store.digests.get(sid("added"))?.get(noteField)).toBe("initialized");
      expect(reader.store.digests.get(sid("replaced"))?.get(noteField)).toBe("new");
    } finally {
      await reader.close();
    }
  });

  it("persists deletion and reports rows that cannot be parsed", async () => {
    const path = join(tempDir, "deleted.db");
    const first = await openStore(path);
    first.store.get(sid("session-a")).set(noteField, "alpha");
    first.store.get(sid("session-b")).set(noteField, "beta");
    expect(first.store.delete(sid("session-a"))).toBe(true);
    expect(first.store.delete(sid("missing"))).toBe(false);
    await first.close();

    const second = await openStore(path);
    expect(second.store.digests.has(sid("session-a"))).toBe(false);
    expect(second.store.get(sid("session-b")).get(noteField)).toBe("beta");
    await second.close();

    const errors: unknown[] = [];
    const third = await openStore(path, { errors });
    third.scope
      .get(sqlite.SqliteService)
      .write(
        "INSERT INTO session_digests (id, digest, updated_at) VALUES (?, ?, ?)",
        "broken",
        "{not-json",
        1,
      );
    await third.close();

    const fourth = await openStore(path, { errors });
    try {
      expect(fourth.store.digests.has(sid("broken"))).toBe(false);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(Error);
    } finally {
      await fourth.close();
    }
  });

  it("keeps digest persistence with the current store after replacement", async () => {
    const path = join(tempDir, "store-replacement.db");
    const opened = await openStore(path);
    try {
      const retired = opened.store;
      const held = retired.get(sid("kept"));
      held.set(noteField, "first value");
      await retired.flush();

      opened.scope.provide(digestNodeModule.SessionDigestStore);
      await opened.scope.ready();
      const current = opened.scope.get(digestNodeModule.SessionDigestStore);
      expect(current).not.toBe(retired);
      current.get(sid("added")).set(noteField, "current value");

      expect(() => retired.get(sid("kept"))).toThrow("SessionDigestStore is disposed");
      expect(() => retired.get(sid("added"))).toThrow("SessionDigestStore is disposed");
      expect(() => retired.delete(sid("kept"))).toThrow("SessionDigestStore is disposed");
      expect(held.get(noteField)).toBe("first value");
      held.set(noteField, "local edit to the retired digest");
      expect(current.digests.get(sid("kept"))?.get(noteField)).toBe("first value");
      await retired.flush();
    } finally {
      await opened.close();
    }

    const reopened = await openStore(path);
    try {
      expect(reopened.store.digests.get(sid("kept"))?.get(noteField)).toBe("first value");
      expect(reopened.store.digests.get(sid("added"))?.get(noteField)).toBe("current value");
    } finally {
      await reopened.close();
    }
  });

  it("round-trips binary Uint8Array fields via @harness/variants serializer", async () => {
    const bytesField = digestModule.SessionDigest.defineField(
      "test:session-digest:bytes",
      z.instanceof(Uint8Array),
    );
    const path = join(tempDir, "bytes.db");
    const writer = await openStore(path);
    try {
      writer.store.get(sid("bin")).set(bytesField, new Uint8Array([10, 20, 30, 255]));
    } finally {
      await writer.close();
    }

    const reader = await openStore(path);
    try {
      const restored = reader.store.digests.get(sid("bin"))?.get(bytesField);
      expect(restored).toBeInstanceOf(Uint8Array);
      expect(Array.from(restored ?? [])).toEqual([10, 20, 30, 255]);
    } finally {
      await reader.close();
    }
  });
});

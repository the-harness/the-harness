import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("publishes digest changes made by synchronous session status observers", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [digests, sqlite, status, statusNode, transport, web] = await Promise.all([
      modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
        "/packages/session-digest/src/index.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-status/src/variants.ts")>(
        "/packages/session-status/src/variants.ts",
      ),
      modules.load<typeof import("../../packages/session-status/src/index.ts")>(
        "/packages/session-status/src/index.ts",
      ),
      modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
    ]);
    const runtime = web.createServerScope();
    const database = runtime.get(sqlite.SqliteService);
    const signal = new AbortController();
    try {
      const store = runtime.get(digests.SessionDigestStore);
      const host = runtime.get(statusNode.SessionStatusHostService);
      const server = serverCalls(runtime.get(transport.ServerTransport), ownerMeta);
      const open = () =>
        server
          .handleStream("/stream/state-sync:session-status.active", [], undefined, signal.signal)
          [Symbol.asyncIterator]();

      const original = status.CompletedSessionStatus.create();
      const failed = status.FailedSessionStatus.create({ message: "updated by observer" });
      const waiting = status.WaitingForUserSessionStatus.create();
      const second = store.get("second");
      const first = store.get("first");
      second.set(status.sessionStatusField, original);
      first.set(status.sessionStatusField, waiting);

      const subscription = open();
      expect((await subscription.next()).value).toMatchObject({
        type: "snapshot",
        snapshot: { entries: { second: status.SessionStatus.serialize(original) } },
      });
      const stop = host.active.subscribe((frame) => {
        if (frame.set?.["first"] !== undefined) {
          second.set(status.sessionStatusField, failed);
        }
      });
      const completed = status.CompletedSessionStatus.create();
      first.set(status.sessionStatusField, completed);
      stop();
      await store.flush();

      const [row] = await database.read<{ digest: string }>(
        "SELECT digest FROM session_digests WHERE id = ?",
        "second",
      );
      const expected = status.SessionStatus.serialize(failed);
      expect(JSON.parse(row!.digest)).toMatchObject({
        base: { [status.sessionStatusField.name]: expected },
      });
      const reopened = open();
      try {
        expect((await reopened.next()).value).toMatchObject({
          type: "snapshot",
          snapshot: { entries: { second: expected } },
        });
        expect((await subscription.next()).value).toEqual({
          type: "frame",
          frame: { type: "patch", set: { first: status.SessionStatus.serialize(completed) } },
        });
        expect((await subscription.next()).value).toEqual({
          type: "frame",
          frame: { type: "patch", set: { second: expected } },
        });
      } finally {
        await reopened.return?.();
        await subscription.return?.();
      }
    } finally {
      signal.abort();
      runtime.dispose();
      await database.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
}, 15_000);

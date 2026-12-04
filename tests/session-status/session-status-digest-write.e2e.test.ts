import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { serverCalls } from "../helpers/server-calls.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("publishes changes to the effective session status while its base is rewritten", async () => {
  const directory = mkdtempSync(join(tmpdir(), "harness-status-digest-"));
  const harness = await createHarnessModules();
  try {
    const [di, sqlite, rpc, stream, transport, sync, digest, status, statusNode] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      harness.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
      harness.load<typeof import("../../packages/stream/src/index.ts")>(
        "/packages/stream/src/index.ts",
      ),
      harness.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      harness.load<typeof import("../../packages/state-sync/src/index.ts")>(
        "/packages/state-sync/src/index.ts",
      ),
      harness.load<typeof import("../../packages/session-digest/src/index.ts")>(
        "/packages/session-digest/src/index.ts",
      ),
      harness.load<typeof import("../../packages/session-status/src/types.ts")>(
        "/packages/session-status/src/types.ts",
      ),
      harness.load<typeof import("../../packages/session-status/src/index.ts")>(
        "/packages/session-status/src/index.ts",
      ),
    ]);

    const path = join(directory, "status.db");
    const database = di.createDescriptor(sqlite.SqliteService, { path });
    function createRuntime() {
      const scope = di.createRootScope();
      scope.provideAll([
        database,
        digest.SessionDigestStore,
        [transport.ServerTransport, transport.RootServerTransport],
        rpc.RpcServerService,
        stream.StreamServerService,
        sync.StateSyncServerService,
        statusNode.SessionStatusHostService,
      ]);
      scope.setup(() => statusNode.useSessionStatusHandlers());
      return scope;
    }
    const root = createRuntime();
    const store = root.get(digest.SessionDigestStore);
    const id = "conversation";
    const secondId = "second-conversation";
    const field = status.sessionStatusField;
    const entry = store.get(id);
    const second = store.get(secondId);
    const owner = root.createChild();
    const controller = new AbortController();
    const subscribe = (scope = root) => {
      const routes = serverCalls(scope.get(transport.ServerTransport));
      return routes.handleStream(
        "/stream/state-sync:session-status.active",
        [],
        undefined,
        controller.signal,
      )[Symbol.asyncIterator]();
    };
    const first = subscribe();
    const peer = subscribe();
    const blocked = (reason: string) => status.WaitingForUserSessionStatus.create({ reason });
    try {
      const original = blocked("Original base");
      entry.set(field, original);
      const slot = owner.run(() => entry.hook(field));
      const projected = blocked("Waiting for input");
      const reviewBase = blocked("Needs review");
      const reviewing = blocked("Waiting for review");
      const retirementBase = blocked("Review ended");
      const lastProjection = blocked("Ready after review");
      owner.run(() => slot.use((_, next) => {
        const base = next();
        if (base === retirementBase) return lastProjection;
        return base === reviewBase ? reviewing : projected;
      }));
      second.set(field, blocked("Original second base"));
      const snapshot = {
        type: "snapshot",
        snapshot: {
          entries: {
            [id]: { reason: "Waiting for input" },
            [secondId]: { reason: "Original second base" },
          },
        },
      };
      expect((await first.next()).value).toMatchObject(snapshot);
      const activateBase = blocked("Activate second hook");
      const secondProjection = blocked("Waiting for confirmation");
      owner.run(() => second.hook(field).use((_, next) => {
        const base = next();
        return base === activateBase ? secondProjection : base;
      }));

      entry.set(field, original);
      entry.set(field, blocked("Changed base"));
      expect((await peer.next()).value).toMatchObject(snapshot);

      entry.set(field, reviewBase);
      const update = {
        type: "frame",
        frame: { type: "patch", set: { [id]: { reason: "Waiting for review" } } },
      };
      expect((await first.next()).value).toMatchObject(update);
      expect((await peer.next()).value).toMatchObject(update);

      second.set(field, activateBase);
      const secondUpdate = {
        type: "frame",
        frame: { type: "patch", set: { [secondId]: { reason: "Waiting for confirmation" } } },
      };
      expect((await first.next()).value).toMatchObject(secondUpdate);
      expect((await peer.next()).value).toMatchObject(secondUpdate);

      const reasons: string[] = [];
      const host = root.get(statusNode.SessionStatusHostService).active;
      const stop = host.subscribe(({ set }) => {
        const change = set?.[id] as { readonly reason?: string } | undefined;
        if (change?.reason === undefined) return;
        reasons.push(change.reason);
        if (change.reason === "Ready after review") owner.dispose();
      });
      try {
        entry.set(field, retirementBase);
        expect(reasons).toEqual(["Ready after review"]);
        expect(entry.get(field)).toBe(lastProjection);
      } finally {
        stop();
      }
      await store.flush();

      const reopened = createRuntime();
      const restoredStore = reopened.get(digest.SessionDigestStore);
      const recovered = subscribe(reopened);
      try {
        expect((await recovered.next()).value).toMatchObject({
          type: "snapshot",
          snapshot: {
            entries: {
              [id]: { reason: "Ready after review" },
              [secondId]: { reason: "Waiting for confirmation" },
            },
          },
        });
        const restored = restoredStore.get(id);
        restored.set(field, blocked("Updated after reopening"));
        expect((await recovered.next()).value).toMatchObject({
          type: "frame",
          frame: { type: "patch", set: { [id]: { reason: "Updated after reopening" } } },
        });
        expect(restoredStore.get(secondId).delete(field)).toBe(true);
        expect((await recovered.next()).value).toMatchObject({
          type: "frame",
          frame: { type: "patch", delete: [secondId] },
        });
        await restoredStore.flush();
      } finally {
        await recovered.return?.();
        const db = reopened.get(sqlite.SqliteService);
        reopened.dispose();
        await db.close();
      }
    } finally {
      controller.abort();
      await Promise.all([first.return?.(), peer.return?.()]);
      const db = root.get(sqlite.SqliteService);
      root.dispose();
      await db.close();
    }
  } finally {
    await harness.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

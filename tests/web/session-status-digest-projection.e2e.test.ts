import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as digests from "../../packages/session-digest/src/index.ts";
import * as statusNode from "../../packages/session-status/src/index.ts";
import * as status from "../../packages/session-status/src/variants.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("publishes digest changes made by synchronous session status observers", async () => {
  stubServerEnv();
  const runtime = web.createServerScope();
  const database = runtime.get(sqlite.SqliteService);
  const signal = new AbortController();
  try {
    const store = runtime.get(digests.SessionDigestStore);
    const host = runtime.get(statusNode.SessionStatusHostService);
    const server = serverCalls(runtime.get(transport.ServerTransport), ownerMeta());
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
}, 15_000);
